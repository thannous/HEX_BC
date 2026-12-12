"use client";

import { usePipeRetainProof } from "./usePipeRetainProof";
import { appliedPipeTrace } from "@/lib/takeoff/plan-traces/trace-pick";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { isRightRefusal } from "@/components/takeoff/item-detail/useCompletions";
import { useWorkspacePanelState } from "@/components/workspace";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { sameCountPage } from "@/lib/takeoff/count-marks-view";
import {
  PLAN_TRACE_COMMAND_GESTURES,
  PLAN_TRACE_READ_ONLY_LABELS,
  type PlanTraceAddGesture,
  type PlanTraceCommand,
  type PlanTraceGesture,
  type PlanTracesView,
} from "@/lib/takeoff/plan-traces/api-contracts";
import { createPlanTracesClient, type PlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import { PLAN_TRACE_LIMITS, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { drawnSurfaceAt } from "@/lib/takeoff/plan-traces/drawn-surface";
import { distanceToPlanTrace, fromPagePoint, halfwayAlong, planTraceShapeProblem, screenToleranceInPoints, surfaceCentre,
  toPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import {
  formatHandQuantity,
  HAND_MEASURE_GESTURES,
  HAND_MEASURE_MIN_POINTS,
  HAND_MEASURE_SENTENCES as SAY,
  HAND_MEASURE_TOLERANCE_PX,
  HAND_MEASURE_UNIT,
  HAND_MEASURE_WORDS,
  HAND_FILL_TAKEN_SENTENCES,
  HAND_SCALE_TYPED_REFUSALS,
  handFillRefusal,
  handFillTaken,
  handMeasureCommandPage,
  handMeasureOf,
  handMeasureSummary,
  handPickTolerancePx,
  handScaleOffer,
  handTraceProblem,
  handTraceTap,
  pageScaleFrozen,
  roundPlanTraceCommand,
  coveredByPlanPaths,
  SAME_PATH_TOLERANCE_PT,
  samePlanPath,
  type HandGesture,
  type HandMeasure,
  type HandMeasurePointer,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { cartoucheHandScale, handScaleDenominator, planTraceView } from "@/lib/takeoff/plan-traces/scale";
import { formatPlanTraceValue, planTraceValue, previewSurface, sumPlanTraceValues, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { TRACE_PICK_SENTENCES, tracePickUnavailableReason, type TracePicked } from "@/lib/takeoff/plan-traces/trace-pick";

import {
  HandMeasuresContext, HandTipContext, type HandTip,
  type HandMeasuresContextValue,
  type HandMeasuresFrame,
  type HandMeasuresRetain,
  type HandMeasuresTarget,
  type HandNotice,
  type HandStrokes,
  type HandTraceShown,
  type HandTool,
  type TracePickAttach,
} from "./handMeasuresContext";
import { useHandBandExclusion } from "@/components/takeoff/shared-bands/sharedBandsContext";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";

import { HandMeasuresRemoveDialog } from "./HandMeasuresRemoveDialog";
import { useHandCarry, type HandCarry } from "./useHandCarry";
import { sameTrace, useHandFollow } from "./useHandFollow";
import { useHandOverlap, type HandOverlapAccepted, type HandOverlapGo } from "./useHandOverlap";
import { useHandStrokes } from "./useHandStrokes";

export { useHandMeasures, HAND_MEASURES_PANEL_ID } from "./handMeasuresContext";
export type { HandMeasurePrefill, HandMeasuresRetain, HandMeasuresTarget } from "./handMeasuresContext";

/**
 * The hand measures of a poste on its plan (the detail of a poste): one state for the layer over the plan, the tools of
 * the toolbar and the panel « Mesures à la main », fed by the tracés' reader and changed only by their command.
 *
 * - The poste's measure (lengths, or surfaces for a poste in m²) is read once from its unit (handMeasureOf): the kind of
 *   the tracé laid, the gestures offered, the total read and the words said follow it. Each gesture has its own branch
 *   of the pointing (`act`) and its own state: a stroke's points here, a run's selection in useHandFollow, a zone found
 *   round a tap here (« Remplir une zone »: shown on the plan, saved only by « Enregistrer la zone »).
 * - The tracés of the copy are read once per poste and copy, and read again after each command applied.
 * - A stroke is kept until its command is applied. « stale »: the page is read again, the stroke kept, the member told.
 *   A refusal: its sentence, the stroke kept. A network failure: the stroke kept and « Réessayer » (or « Terminer »)
 *   sends the very same command (its intention key, its revision), which the server replays if it had applied it.
 * - The printed strokes of a page are read once (useHandStrokes), when a tool first needs them; tracing never waits.
 * - A page with no tracé yet has its own scale and size read once shown (its probe, for any member who may read it): the
 *   panel says that scale and a stroke laid there has its value before the first command registers the page.
 * - A tool asked on a page whose scale is known to be unusable starts with posing the scale (the member may decline).
 *   Where the page has none, its title block's unchecked ratio is offered in one gesture (cartoucheHandScale), posed as
 *   a hand scale on the page's middle axis; a tracé or a take saved without a value says so with the same offer.
 * - While a hand tool is on, the counted marks' pointing mode is off, and the other way round.
 * - « Tracer puis choisir » (tool « pick »): the stroke is laid with the gestures of « Tracer », in the measure the member
 *   chose, for no poste; « Terminer » keeps it as `picked` and writes nothing. The window (TracePickWindow) attaches it to
 *   the poste chosen (`pick.attach`, a command like any add), or lets it go (`pick.erase`, « Rétablir » for a few
 *   seconds). On a poste whose unit the hand measures do not serve, the scope offers this tool alone (`pickOnly`).
 *
 * Nothing here is given to the plan reader, the assistant, WebMCP or any model: the tracés are the member's own measure.
 */

const newKey = () => crypto.randomUUID();
const NO_GESTURES: readonly HandGesture[] = [];

/** A notice said of the stroke as it stood (too short, an outline that crosses itself) goes once the stroke changes. */
const strokeChanged = (notice: HandNotice | null) => (notice?.stroke ? null : notice);

/**
 * What a tap says on a page whose strokes were not read: their own sentence for « Suivre un trait »; for « Remplir une
 * zone », the surface's (handFillRefusal, or that the reading failed), with « Tracer une surface » offered.
 */
const strokesRefused = (tool: HandTool, strokes: Extract<HandStrokes, { status: "refused" }>): HandNotice => (tool === "fill"
  ? { text: handFillRefusal(strokes) ?? SAY.fillStrokesFailed, tone: "warning", manual: true } : { text: strokes.sentence, tone: "warning" });

/** Gestures in commands of at most PLAN_TRACE_COMMAND_GESTURES, sent one after the other. */
const inBatches = <T,>(items: readonly T[]) => Array.from({ length: Math.ceil(items.length / PLAN_TRACE_COMMAND_GESTURES) },
  (_, index) => items.slice(index * PLAN_TRACE_COMMAND_GESTURES, (index + 1) * PLAN_TRACE_COMMAND_GESTURES));

type Failed = { command: PlanTraceCommand; after: After };
type PendingUndo = { ids: string[]; removedBefore: number };
function unconfirmedUndo(command: PlanTraceCommand, after: Extract<After, { kind: "undo" }>): PendingUndo {
  const confirmed = after.through - command.gestures.length;
  return { ids: after.ids.slice(confirmed), removedBefore: after.removedBefore + confirmed };
}
type ScaleDraft = HandMeasuresContextValue["scaleDraft"];
type Saved = { id: string; page: number; kind: HandMeasure; points: PlanTracePoint[]; origin: "hand" | "drawing" };
/** Runs taken at once (« Prendre »): each laid as a tracé, in batches, on a page; how many were already measured. */
type Take = { page: number; adds: Array<{ id: string; points: PlanTracePoint[] }>; skipped: number };
/**
 * What a command does once applied, and what it keeps when it is not. A batch of a take: its ids, its take, and how many
 * of the take's runs are written once it is (`through`), for a retried batch to end the take as a first send would.
 */
type After = { kind: "trace" } | { kind: "fill" } | { kind: "take"; ids: string[]; take: Take; through: number }
  | { kind: "undo"; ids: string[]; through: number; removedBefore: number }
  | { kind: "remove"; restore: HandNotice["restore"] | null; said: string } | { kind: "restore" } | { kind: "scale" };

export function HandMeasuresScope({ projectId, target, page, showPage, retain = null, client: given, onRefused, carry = null, onCarried,
  children, planAreas }: {
  projectId: string;
  /** The poste and its plan's sealed copy; null where the screen offers no hand measure. */
  target: HandMeasuresTarget | null;
  page: number;
  showPage: (page: number) => void;
  retain?: HandMeasuresRetain | null;
  planAreas?: readonly TakeoffPlanArea[];
  /** The reader and the command to use; by default the affaire's route. */
  client?: PlanTracesClient;
  /** Told of a read refused for the member's right: the screen withdraws itself. Returns whether it was one. */
  onRefused?: (caught: unknown) => boolean;
  /** What a poste chosen in « Postes compatibles » opens with (useHandCarry), and who is told once it is applied. */
  carry?: HandCarry | null;
  onCarried?: (key: string) => void;
  children: ReactNode;
}) {
  const client = useMemo(() => given ?? createPlanTracesClient(projectId), [given, projectId]);
  const identity = target ? `${target.itemId}|${target.plan.logicalId}|${target.plan.contentSha256}` : null;

  const [view, setView] = useState<PlanTracesView | null>(null);
  const [status, setStatus] = useState<HandMeasuresContextValue["status"]>("loading");
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState<HandMeasuresFrame | null>(null);
  const [tool, setToolState] = useState<HandTool | null>(null);
  const [scaleFirst, setScaleFirst] = useState<HandTool | null>(null);
  /** The page (of this poste and copy) where the member declined posing the scale first. */
  const [declined, setDeclined] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ page: number; points: PlanTracePoint[] }>({ page, points: [] });
  /** « Tracer puis choisir »: the measure chosen (null: the poste's, else a length), the stroke finished, the one erased. */
  const [pickChoice, setPickChoice] = useState<HandMeasure | null>(null);
  const [picked, setPicked] = useState<TracePicked | null>(null);
  const [erased, setErased] = useState<TracePicked | null>(null);
  /**
   * A poste whose unit the hand measures do not serve reads the copy's tracés only once « Tracer puis choisir » is asked
   * (`pickWanted`): a poste counted in pieces opens with no request of them. The tool turns on once they are read.
   */
  const [pickWanted, setPickWanted] = useState(false);
  const [pickAsked, setPickAsked] = useState(false);
  /**
   * A page shown with no tracé yet, read once per poste, copy and page (the key: `${identity}|${page}`), for whoever may
   * read it: its size and its own scale, as the plan's reading gives them (probe). The panel says that scale, a stroke
   * laid there has its value before the first command, and the scale is asked first where there is none. Still reading,
   * failed, or read without a page (`value` null: registered meanwhile), the page's scale is unknown until its first
   * command, as before. A failed probe is read again only when asked: « Tracer puis choisir » or « Réessayer ».
   */
  const [probes, setProbes] = useState<ReadonlyMap<string, { status: "reading" } | { status: "failed" }
    | { status: "read"; value: PlanTracesView["probe"] | null }>>(() => new Map());
  const probesAsked = useRef(new Set<string>());
  /**
   * « Tracer », « Suivre » or « Remplir » asked on a page with no tracé yet while its probe reads: turned on once it is
   * answered, through the same request (setTool), so the scale is asked first where the page has none. A failed probe
   * lets it go on as on a page whose scale is unknown.
   */
  const [toolAsked, setToolAsked] = useState<HandTool | null>(null);
  /** « Remplir une zone »: the zone found round the last tap (`at`), on its page, not saved yet. */
  const [fill, setFill] = useState<{ page: number; points: PlanTracePoint[]; at: PlanTracePoint } | null>(null);
  const [pointer, setPointer] = useState<PlanTracePoint | null>(null);
  const [snap, setSnap] = useState(true);
  const [scaleDraft, setScaleDraft] = useState<ScaleDraft>({ page, from: null, to: null });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<HandNotice | null>(null);
  // Each announcement counted, a gesture's wait (« modification en cours ») aside: what a command said is told by its count,
  // never by its words, which may repeat the last (fillSaid).
  const [{ text: announcement, spoken }, setAnnouncement] = useReducer((current: { text: string; spoken: { text: string; count: number } },
    text: string) => ({ text, spoken: text === SAY.busy ? current.spoken : { text, count: current.spoken.count + 1 } }),
  { text: "", spoken: { text: "", count: 0 } });
  const [busy, setBusy] = useState(false);
  /**
   * Reads of the tracés in flight, whoever asked them (a command's own, the one after a take or its retry): with `busy`,
   * the total shown may be about to change (`settling`), and « Retenir » waits for it.
   */
  const [reading, setReading] = useState(0);
  const [failed, setFailed] = useState<Failed | null>(null);
  // An interrupted undo whose command can no longer be replayed (stale revision or turned page). Only offer
  // the remaining ids, on their original page, once a fresh read is available. Never resume writes automatically.
  const [pausedUndos, setPausedUndos] = useState(new Map<number, PendingUndo>());
  const pauseUndo = useCallback((at: number, pending: PendingUndo) => {
    setPausedUndos(previous => new Map(previous).set(at, pending));
  }, []);
  /**
   * A tap of « Suivre un trait » or « Remplir une zone » made while the page's strokes are read: taken once they are, or
   * answered by their refusal; dropped with its tool.
   */
  const [waiting, setWaiting] = useState<{ page: number; point: PlanTracePoint; kind: HandMeasurePointer; tool: HandTool } | null>(null);
  /** Runs just added, drawn until the view read again carries them. */
  const [justSaved, setJustSaved] = useState<Saved[]>([]);
  const panel = useWorkspacePanelState(false);
  /** The stroke cards mounted, where the real length of a dimension pointed is typed (the panel's form otherwise). */
  const [entryHosts, setEntryHosts] = useState(0);
  const entryHostsRef = useRef(0);
  entryHostsRef.current = entryHosts;
  const hostScaleEntry = useCallback(() => {
    setEntryHosts((count) => count + 1);
    return () => setEntryHosts((count) => count - 1);
  }, []);
  const marks = useCountMarks();
  // What a gesture did is said in the interface's language, read when it is said (a stable function for the callbacks).
  const language = useUiLanguage().text;
  const languageRef = useRef(language);
  languageRef.current = language;
  const uiText = useCallback((value: string) => languageRef.current(value), []);

  // Another poste or copy starts from nothing.
  const [shownIdentity, setShownIdentity] = useState(identity);
  if (shownIdentity !== identity) {
    setShownIdentity(identity);
    setView(null);
    setStatus("loading");
    setToolState(null);
    setScaleFirst(null);
    setDraft({ page, points: [] });
    setPicked(null);
    setErased(null);
    setPickWanted(false);
    setPickAsked(false);
    setToolAsked(null);
    setFill(null);
    setScaleDraft({ page, from: null, to: null });
    setSelectedId(null);
    setRemoving(null);
    setNotice(null);
    setFailed(null);
    setPausedUndos(new Map());
    setJustSaved([]);
    setDeclined(null);
    setWaiting(null);
    // A command still under way belongs to the poste it was sent for: it writes nothing here (run checks the identity).
    setBusy(false);
  }
  // A stroke, a dimension pointed, a notice (its « Annuler »), a selection belong to their page.
  const [shownPage, setShownPage] = useState(page);
  if (shownPage !== page) {
    if (identity === shownIdentity) {
      if (failed?.after.kind === "undo" && failed.command.page.page === shownPage) {
        pauseUndo(shownPage, unconfirmedUndo(failed.command, failed.after));
      } else if (notice?.undo && notice.undoRemoved !== undefined) {
        pauseUndo(shownPage, { ids: notice.undo, removedBefore: notice.undoRemoved });
      }
    }
    setShownPage(page);
    setToolAsked(null);
    setDraft({ page, points: [] });
    setPicked(null);
    setErased(null);
    setFill(null);
    setScaleDraft({ page, from: null, to: null });
    // Its « Réessayer » with it; the command it held is let go once drawn, the page read again (below).
    setNotice(null);
    setSelectedId(null);
    // The scale asked first belongs to the page that asked it.
    if (scaleFirst !== null) {
      setScaleFirst(null);
      if (tool === "scale") setToolState(null);
    }
  }

  const shownFrame = frame && frame.page === page ? frame : null;
  // The screen's scale where the plan is shown, read when the member acts: a zoom under way shows the sheet at another
  // scale than the one drawn, and draws nothing here until it ends (usePlanLiveView). A tolerance in pixels of the screen
  // counted at a scale read at a render would be the one of the plan before the zoom.
  const scaleNow = useCallback(() => shownFrame?.scale() ?? 0, [shownFrame]);

  // The latest read wins; a read for another poste or copy is dropped. Every page of the copy comes in one read.
  const reads = useRef(0);
  /** The page shown now: a command's notice is said only on the page it was about. */
  const pageRef = useRef(page);
  pageRef.current = page;
  const latest = useRef({ identity });
  latest.current = { identity };
  /** Whether the screen still shows the poste, copy and page a gesture was asked on, once its answer comes. */
  const stillAsked = useCallback((asked: { identity: string | null; page: number }) =>
    latest.current.identity === asked.identity && pageRef.current === asked.page, []);
  const refusedRef = useRef(onRefused);
  refusedRef.current = onRefused;
  const targetRef = useRef(target);
  targetRef.current = target;
  const read = useCallback(async (): Promise<PlanTracesView | null> => {
    const asked = targetRef.current;
    if (!asked || !identity) return null;
    const seq = ++reads.current;
    setReading((count) => count + 1);
    try {
      const next = await client.read({ planLogicalId: asked.plan.logicalId, planContentSha256: asked.plan.contentSha256,
        itemId: asked.itemId, probe: null });
      if (seq !== reads.current || latest.current.identity !== identity) return null;
      setView(next);
      setStatus("ready");
      setJustSaved([]);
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
    } finally {
      setReading((count) => count - 1);
    }
  }, [client, identity]);
  /**
   * The probe of a page with no tracé yet, apart from the reads above: it never drops nor replaces their view, nor makes
   * the screen wait (`reading`), and a failure leaves the page's scale unknown (`failed`), never the screen in error.
   * Asked once per key, unless `again` (a request of the member's after a failure); its answer kept under its key
   * whatever is shown when it comes (the key names its poste, copy and page).
   */
  const probeRead = useCallback((probePage: PlanTraceCommand["page"], at: string, again = false) => {
    const asked = targetRef.current;
    if (again) probesAsked.current.delete(at);
    if (!asked || probesAsked.current.has(at)) return;
    probesAsked.current.add(at);
    setProbes((current) => new Map(current).set(at, { status: "reading" }));
    const settle = (entry: { status: "failed" } | { status: "read"; value: PlanTracesView["probe"] | null }) =>
      setProbes((current) => new Map(current).set(at, entry));
    client.read({ planLogicalId: asked.plan.logicalId, planContentSha256: asked.plan.contentSha256, itemId: asked.itemId,
      probe: { page: probePage.page, planFileId: probePage.plan_file_id, geometry: probePage.geometry } })
      .then((next) => settle({ status: "read", value: next.probe ?? null }), () => settle({ status: "failed" }));
  }, [client]);
  /** « Réessayer »: the probes that failed are read again (by the effect below, once the tracés are read). */
  const forgetFailedProbes = useCallback(() => {
    const failedKeys = [...probes].flatMap(([key, entry]) => (entry.status === "failed" ? [key] : []));
    if (!failedKeys.length) return;
    for (const key of failedKeys) probesAsked.current.delete(key);
    setProbes((current) => {
      const next = new Map(current);
      for (const key of failedKeys) if (next.get(key)?.status === "failed") next.delete(key);
      return next;
    });
  }, [probes]);
  const readLazily = Boolean(target) && !handMeasureOf(target?.unit) && !pickWanted;
  useEffect(() => {
    if (!readLazily) void read();
  }, [read, attempt, readLazily]);

  /**
   * The command lost to the network let go with the gesture it was for, and only it (`kinds`): the stroke changed,
   * cancelled or left with its tool, the zone cancelled, replaced or left, the take whose selection is let go; a removal,
   * a restoring or a scale keeps its own. Its « Réessayer » goes with it (a take's « Annuler » for what it wrote stays).
   * Where nothing of it is left on the screen, the page is read again, which shows the tracé if it was written after
   * all. Not under a stroke still drawn (`readAgain` false): the same stroke finished later is then answered « stale »
   * and recognised as written, never added a second time at a revision read meanwhile.
   */
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const abandonFailed = useCallback((kinds: readonly After["kind"][], readAgain = true) => {
    const held = failedRef.current;
    if (!held || !kinds.includes(held.after.kind)) return;
    failedRef.current = null;
    setFailed(null);
    setNotice((current) => (!current?.retry ? current : current.undo?.length ? { ...current, retry: false } : null));
    if (readAgain) void read();
  }, [read]);

  const itemId = target?.itemId ?? "";
  // The poste's measure, read here and nowhere else on the screen; a unit the hand measures do not serve mounts nothing
  // (see the return).
  const served = handMeasureOf(target?.unit);
  const measure: HandMeasure = served ?? "length";
  const pickOnly = Boolean(target) && !served;
  const gestures: readonly HandGesture[] = served ? HAND_MEASURE_GESTURES[measure] : NO_GESTURES;
  const pickMeasure: HandMeasure = pickChoice ?? served ?? "length";
  // What the stroke being laid measures: the poste's, or the one chosen for « Tracer puis choisir ».
  const strokeMeasure: HandMeasure = tool === "pick" ? pickMeasure : measure;
  // The poste's unit changed under the screen (a length's poste turned to m², or to a unit not served): points laid for
  // one measure are no stroke of the other, and a scale declined was declined for what the other measure could read.
  const [shownMeasure, setShownMeasure] = useState(served);
  if (shownMeasure !== served) {
    setShownMeasure(served);
    setPicked(null);
    setToolState(null);
    setScaleFirst(null);
    setDraft({ page, points: [] });
    setFill(null);
    if (!scaleDraft.to) setScaleDraft({ page, from: null, to: null });
    setPointer(null);
    setDeclined(null);
    setWaiting(null);
    setNotice(strokeChanged);
  }
  const pageView = view?.pages.find((entry) => entry.page === page) ?? null;
  // A page without tracés has no state yet (the reader gives registered pages): its own scale is read by its probe.
  const pageScale = pageView?.scale ?? null;
  const hand = pageView?.handScale ?? null;
  const size = pageView?.size ?? shownFrame?.size ?? null;
  // The page with no tracé yet, as its probe read it: its own scale and size (the basis of the values and of the offer).
  const pageKey = identity ? `${identity}|${page}` : null;
  const probeEntry = !pageView && pageKey ? probes.get(pageKey) ?? null : null;
  const probeHere = probeEntry?.status === "read" ? probeEntry : null;
  const probing = probeEntry?.status === "reading";
  const probeFailed = probeEntry?.status === "failed";
  const basisScale = pageView ? pageScale : probeHere?.value?.scale ?? null;
  const basisSize = pageView ? size : probeHere?.value?.size ?? null;
  const frozen = Boolean(view && (view.sentItemIds.includes(itemId) || view.edit.reason === "sent"));
  const scaleFrozen = Boolean(view && pageScaleFrozen(pageView, view.sentItemIds));
  const readOnly = !view ? null : frozen ? SAY.frozen : view.edit.allowed ? null
    : view.edit.reason ? PLAN_TRACE_READ_ONLY_LABELS[view.edit.reason] : null;
  const pointingBlocked = !shownFrame ? null : pageView && !sameCountPage(pageView.size, shownFrame.size) ? SAY.pageChanged
    : !pageView && !shownFrame.geometry ? SAY.noGeometry : null;
  const canEdit = status === "ready" && Boolean(view?.edit.allowed) && !frozen && !pointingBlocked && shownFrame !== null;
  // Known on a registered page or one its probe read; unknown while the probe reads, or where it could not.
  const offerSize = basisSize ?? size;
  const registered = pageView !== null || probeHere?.value != null;
  const scaleOffer = useMemo(() => offerSize && status === "ready" ? handScaleOffer({ registered,
    scale: basisScale, hand, size: offerSize, measure }) : null, [basisScale, hand, measure, offerSize, registered, status]);
  // The title block's ratio, in one gesture, where a scale is to be posed and may be: never over a page's own usable scale
  // or a hand one, on a contradicted page (canPose), by a member who may not draw, or under a scale a sent poste froze.
  const cartouche = scaleOffer?.kind === "none" && scaleOffer.canPose && canEdit && !scaleFrozen && basisSize
    ? cartoucheHandScale(basisScale, basisSize) : null;

  /** The page a command writes on: the copy, the page and its geometry, registered or as the screen shows it. */
  const commandPage = useCallback(() => (target && shownFrame ? handMeasureCommandPage({ plan: target.plan, page,
    registered: pageView?.geometry ?? null, frameGeometry: shownFrame.geometry }) : null), [page, pageView, shownFrame, target]);
  // A page shown with no tracé yet, once the tracés are read: its probe, once per poste, copy and page.
  const unprobed = status === "ready" && !pageView && pageKey !== null && !probes.has(pageKey);
  useEffect(() => {
    if (!unprobed || !pageKey) return;
    const probePage = commandPage();
    if (probePage) probeRead(probePage, pageKey);
  }, [commandPage, pageKey, probeRead, unprobed]);
  /** The value of points as a tracé of a kind: a length unless said (a printed run followed is always one). */
  const valueOf = useCallback((points: readonly PlanTracePoint[], kind: HandMeasure = "length"): PlanTraceValue | null => {
    // Unknown, not refused, on a page the reader has not registered yet (nor read before the stroke, probe): its value
    // comes with the first command.
    if (!basisSize || points.length < HAND_MEASURE_MIN_POINTS[kind]) return null;
    const shape = { kind, points: [...points] };
    // An outline that crosses itself or encloses nothing has no surface to read yet: no value, rather than « Sans échelle ».
    if (kind === "surface" && planTraceShapeProblem(shape)) return null;
    return planTraceValue(shape, { scale: basisScale, hand, size: basisSize });
  }, [basisScale, basisSize, hand]);

  const traces = useMemo<HandTraceShown[]>(() => {
    // A poste whose unit the measures do not serve shows no tracé of its own: the scope is there for « Tracer puis choisir ».
    const own = pickOnly ? [] : (pageView?.traces ?? []).filter((trace) => trace.itemId === itemId);
    const shown: HandTraceShown[] = own.map((trace) => ({ id: trace.id, shape: { kind: trace.kind, points: trace.points },
      value: trace.value, author: trace.createdBy === view?.viewerId ? null : view?.names[trace.createdBy] ?? uiText("Un autre membre"),
      origin: trace.origin, counted: trace.kind === measure }));
    for (const saved of justSaved) {
      if (saved.page !== page || own.some((trace) => trace.id === saved.id)) continue;
      shown.push({ id: saved.id, shape: { kind: saved.kind, points: saved.points }, value: valueOf(saved.points, saved.kind),
        origin: saved.origin, counted: saved.kind === measure });
    }
    return shown;
  }, [uiText, itemId, justSaved, measure, page, pageView, pickOnly, valueOf, view]);

  const paused = pausedUndos.get(page);
  if (paused && canEdit && !busy && !reading && !failed && shownPage === page && shownIdentity === identity) {
    const remaining = new Map(pausedUndos);
    remaining.delete(page);
    setPausedUndos(remaining);
    const live = new Set(traces.map(trace => trace.id));
    const undo = paused.ids.filter(id => live.has(id));
    if (undo.length) setNotice({ text: uiText("Annulation interrompue. Vérifiez les tracés restants avant de continuer."),
      tone: "warning", undo, undoRemoved: paused.removedBefore });
  }

  /**
   * The poste's followed tracé of this page that a run would count again, if any (another poste's never counts): the
   * same path, or tracés already followed that cover the whole run (a path taken across it, a longer run). A run only
   * partly covered, or a face of a pipe whose axis was taken, is not found (« Limites connues »).
   */
  const takenBy = useCallback((points: readonly PlanTracePoint[]) => {
    if (!size) return null;
    const followed = traces.filter((trace) => trace.origin === "drawing" && trace.shape.kind === "length");
    const lines = (trace: HandTraceShown) => (trace.shape.kind === "length" ? trace.shape.points : []);
    const same = followed.find((trace) => samePlanPath(points, lines(trace), size));
    if (same) return same;
    if (!coveredByPlanPaths(points, followed.map(lines), size)) return null;
    // The tracé under the run's middle, shown as the one that measures it.
    const middle = toPagePoint(halfwayAlong(points, size).point, size);
    return followed.find((trace) => distanceToPlanTrace(trace.shape, middle, size) <= SAME_PATH_TOLERANCE_PT) ?? followed[0] ?? null;
  }, [size, traces]);

  // The tracés kept on this page, every poste's (another poste's are not drawn here), with this screen's own not read back
  // yet: what a tracé about to be kept is compared with (useHandOverlap).
  const liveHere = useMemo(() => [
    ...(pageView?.traces ?? []).map((trace) => ({ id: trace.id, itemId: trace.itemId, kind: trace.kind, points: trace.points })),
    ...justSaved.filter((saved) => saved.page === page && !pageView?.traces.some((trace) => trace.id === saved.id))
      .map((saved) => ({ id: saved.id, itemId, kind: saved.kind, points: saved.points })),
  ], [itemId, justSaved, page, pageView]);
  const overlapContext = useMemo(() => ({ scale: pageScale, hand, size }), [hand, pageScale, size]);
  const sayOverlap = useCallback((text: string, tone: "warning" | "neutral") => {
    setNotice({ text, tone });
    setAnnouncement(text);
  }, []);
  const overlap = useHandOverlap({ page, itemId, live: liveHere, labels: view?.postes ?? {}, context: overlapContext, say: sayOverlap,
    newKey });

  // The printed strokes, read once per page, when a tool first needs them.
  const needsStrokes = tool === "follow" || tool === "fill" || ((tool === "trace" || tool === "pick" || tool === "scale") && snap);
  const { strokes: pageStrokes, retry: retryStrokes } = useHandStrokes(shownFrame?.drawnStrokes ?? null, needsStrokes,
    tool === "follow" ? shownFrame?.printedLabels : undefined);
  const index = pageStrokes.status === "read" ? pageStrokes.index : null;
  // « Remplir une zone » finds the zone in the page's strokes: not offered where they are known not to be read.
  const fillRefusal = gestures.includes("fill") ? handFillRefusal(pageStrokes) : null;
  const followTool = useHandFollow({ index, size, active: tool === "follow", page });
  const sayCarried = useCallback((text: string) => { setNotice({ text, tone: "neutral" }); setAnnouncement(text); }, []);
  const layCarried = useCallback((points: PlanTracePoint[]) => setDraft({ page, points }), [page]);
  // An overlap's warning is about the stroke, the zone or the selection as they stood: any change lets it go, as do the
  // page, the poste and the tool.
  const clearOverlap = overlap.clear;
  const followSelection = followTool.selection;
  useEffect(() => clearOverlap(), [clearOverlap, draft, fill, followSelection, identity, page, tool]);

  // The tools and the marks' pointing exclude each other.
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const applyTool = useCallback((next: HandTool | null) => {
    const before = toolRef.current;
    toolRef.current = next;
    setToolState(next);
    // No tool on, no tool shown as asked first (« Tracer » pressed with nothing on).
    if (next === null) setScaleFirst(null);
    setPointer(null);
    // A stroke is the tool's that laid it: one for the poste is no stroke to choose for, nor the other way round.
    if (next !== "trace" && next !== "pick") setDraft({ page, points: [] });
    else if ((next === "pick") !== (before === "pick") && before !== "scale") setDraft({ page, points: [] });
    if (next !== "pick") setPicked(null);
    if (next !== "fill") setFill(null);
    // The stroke or the zone left with its tool: its command lost to the network is not sent again from another one.
    abandonFailed([...(next !== "trace" ? ["trace" as const] : []), ...(next !== "fill" ? ["fill" as const] : [])]);
    if (next !== null) setScaleDraft({ page, from: null, to: null });
    // A tool started: what the last command said goes, unless it still offers to act on it (« Annuler », « Rétablir »,
    // « Réessayer »), as a notice of the stroke goes once the stroke changes.
    if (next !== null) setNotice((current) => (current?.undo?.length || current?.restore || current?.retry ? current : null));
    if (next !== null && marks && marks.mode.kind !== "idle") marks.cancelMode();
  }, [abandonFailed, marks, page]);
  /**
   * A tool asked: on a page whose own scale is known to be unusable, the scale is posed first, unless declined there.
   * `byMember`: asked by the member, not turned on once what it waited for is read (below); only such a request reads
   * again a probe that failed.
   */
  const askTool = useCallback((next: HandTool | null, byMember: boolean) => {
    // A tool asked by the member replaces the one waiting for the probe (and « Tracer puis choisir » waiting for it).
    if (byMember) {
      setToolAsked(null);
      if (next !== "pick") setPickAsked(false);
    }
    // Not read yet (a poste the hand measures do not serve): read first, the tool turned on once read (below).
    if (next === "pick" && readLazily) {
      setPickWanted(true);
      setPickAsked(true);
      return;
    }
    // A gesture the poste's measure does not have (a printed run is no surface) is not turned on, wherever it is asked from.
    if (next !== null && next !== "scale" && next !== "pick" && !gestures.includes(next)) return;
    // Nor « Remplir une zone » on a page whose strokes cannot be read: why is said, and the outline traced by hand offered.
    if (next === "fill" && fillRefusal) {
      setNotice({ text: fillRefusal, tone: "warning", manual: true });
      setAnnouncement(fillRefusal);
      return;
    }
    // « Tracer puis choisir » waits for the probe of a page with no tracé yet (asked here if it was not yet, or again
    // after a failure when the member asks): its stroke then has its value, and the scale is asked before it where there
    // is none. It never traces without one: a probe failed again is said, and the next request reads it again.
    if (next === "pick" && status === "ready" && !pageView && !probeHere && canEdit && pageKey) {
      const probePage = commandPage();
      if (probePage && (!probeFailed || byMember)) {
        setPickAsked(true);
        probeRead(probePage, pageKey, probeFailed);
        return;
      }
      if (probePage) {
        const why = uiFill(uiText("« Tracer puis choisir » demande une échelle sur cette page : {raison}"), { raison: uiText(SAY.scaleUnread) });
        setNotice({ text: why, tone: "warning" });
        setAnnouncement(why);
        return;
      }
    }
    // The other gestures wait for the probe under way of a page with no tracé yet, so the scale is asked first where the
    // page has none; one not asked yet is asked now. A failed probe does not hold them: the scale is unknown there.
    if ((next === "trace" || next === "follow" || next === "fill") && status === "ready" && !pageView && !probeHere
      && !probeFailed && canEdit && pageKey) {
      const probePage = commandPage();
      if (probePage) {
        setToolAsked(next);
        probeRead(probePage, pageKey);
        return;
      }
    }
    // It reads the scale for what it measures, which may not be the poste's measure; it never traces without one.
    const offer = next === "pick" && basisSize && status === "ready"
      ? handScaleOffer({ registered: true, scale: basisScale, hand, size: basisSize, measure: pickMeasure }) : scaleOffer;
    if (next === "pick" && offer?.kind === "none" && (!offer.canPose || scaleFrozen)) {
      const why = uiFill(uiText("« Tracer puis choisir » demande une échelle sur cette page : {raison}"), { raison: offer.reason });
      setNotice({ text: why, tone: "neutral" });
      setAnnouncement(why);
      return;
    }
    const needsScale = (next === "trace" || next === "follow" || next === "fill" || next === "pick") && offer?.kind === "none" && offer.canPose
      && !scaleFrozen && (next === "pick" || declined !== `${identity}|${page}`) && canEdit;
    setScaleFirst(needsScale ? next : null);
    applyTool(needsScale ? "scale" : next);
    if (needsScale) setAnnouncement(SAY.scaleFirst);
  }, [applyTool, canEdit, commandPage, declined, fillRefusal, gestures, hand, identity, page, pageKey, pageView, pickMeasure, probeFailed,
    probeHere, probeRead, readLazily, scaleFrozen, scaleOffer, status, uiText, basisScale, basisSize]);
  const setTool = useCallback((next: HandTool | null) => askTool(next, true), [askTool]);
  const poseScale = useCallback<HandMeasuresContextValue["poseScale"]>((view) => {
    if (!canEdit || scaleFrozen || busy) return;
    setTool("scale");
    setScaleDraft({ page, from: null, to: null, view });
  }, [busy, canEdit, page, scaleFrozen, setTool]);
  // The gesture asked while the probe read: on once it is answered, its scale asked first where the page has none.
  // Dropped where the member may no longer draw meanwhile (a failed read, a right lost).
  useEffect(() => {
    if (!toolAsked || probing) return;
    const asked = toolAsked;
    setToolAsked(null);
    if (status === "ready" && canEdit) askTool(asked, false);
  }, [askTool, canEdit, probing, status, toolAsked]);
  const declineScale = useCallback(() => {
    const next = scaleFirst;
    setDeclined(`${identity}|${page}`);
    setScaleFirst(null);
    applyTool(next);
  }, [applyTool, identity, page, scaleFirst]);
  useHandCarry({ carry, itemId, plan: target ? `${target.plan.logicalId}|${target.plan.contentSha256}` : null, page,
    // Not while a tool waits for the page's probe: the tool carried is the one turned on once it is answered.
    ready: status === "ready" && canEdit && !probing && toolAsked === null, tool, setTool, index,
    strokesRefused: pageStrokes.status === "refused", select: followTool.select, scale: scaleNow(), layDraft: layCarried, say: sayCarried, onCarried });
  const marksPointing = marks ? marks.mode.kind !== "idle" : false;
  useEffect(() => {
    if (!marksPointing) return;
    setToolAsked(null);
    applyTool(null);
  // Only the marks' mode turning on turns the tool off.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marksPointing]);
  // No tool where the member may not draw, nor while the tracés are not read (a failed read): a tool never looks on and
  // does nothing.
  const offered = (asked: HandTool | null) => asked === null || asked === "scale" || asked === "pick" || gestures.includes(asked);
  if ((tool !== null || scaleFirst !== null) && (status !== "ready" || !canEdit || !offered(tool) || !offered(scaleFirst))) {
    setToolState(null);
    setScaleFirst(null);
    // Left as by hand (applyTool): its stroke and its zone go with it, its tap waiting too (dropped with its tool below),
    // and where the keyboard pointed.
    setPointer(null);
    setDraft({ page, points: [] });
    setPicked(null);
    setFill(null);
  }
  // The tool off, by hand or not: its stroke's or its zone's command lost to the network is not sent again (applyTool).
  useEffect(() => {
    if (tool === null) abandonFailed(["trace", "fill"], status === "ready");
  }, [abandonFailed, status, tool]);
  // Nor from another page: the command lost on a page turned away from goes, and the page read again shows whether it
  // was written after all (a zone written, its answer lost, is then listed and counted, never saved twice).
  useEffect(() => {
    if (failed && failed.command.page.page !== page) abandonFailed([failed.after.kind], status === "ready");
  }, [abandonFailed, failed, page, status]);

  /** Where a point is caught on the printed strokes within 6 screen pixels (an end, a junction, a turn, the stroke). */
  const catchAt = useCallback((point: PlanTracePoint) => {
    if (!snap || !index || !shownFrame) return null;
    const pageSize = index.strokes.pageSize;
    const caught = index.snap(toPagePoint(point, pageSize), screenToleranceInPoints(HAND_MEASURE_TOLERANCE_PX.snap, scaleNow()));
    if (!caught) return null;
    const back = fromPagePoint(caught.point, pageSize);
    return { point: { x: Math.min(1, Math.max(0, back.x)), y: Math.min(1, Math.max(0, back.y)) }, kind: caught.kind };
  }, [index, scaleNow, shownFrame, snap]);
  const snapped = useCallback((point: PlanTracePoint) => catchAt(point)?.point ?? point, [catchAt]);


  /** The revision each page reached by this screen's own commands: a second command never waits for a read. */
  const reached = useRef(new Map<string, number>());
  const revisionOf = useCallback((number: number) => Math.max(pageView?.page === number ? pageView.revision : 0,
    reached.current.get(`${identity}|${number}`) ?? 0), [identity, pageView]);

  /** Why the last command was not applied, in its own words (a take that stops says it). */
  const lastRefusal = useRef<string | null>(null);
  /** One command, its answer applied to the screen; whether it was applied (or replayed). */
  const run = useCallback(async (command: PlanTraceCommand, after: After, retrying = false): Promise<boolean> => {
    setBusy(true);
    if (pageRef.current === command.page.page) setNotice(null);
    lastRefusal.current = null;
    const at = identity;
    const here = () => latest.current.identity === at && pageRef.current === command.page.page;
    // A held failure is let go by its own command's answer only: another command's says nothing of it.
    const settled = (current: Failed | null) => (current?.command.intent_key === command.intent_key ? null : current);
    try {
      const result = await client.edit(command);
      if (latest.current.identity !== at) return false;
      if (result.outcome === "overlap") {
        // A tracé kept meanwhile, by another member or another screen, under what this one was about to keep: nothing
        // written, the stroke or the zone kept; read again, the next « Terminer » shows the warning (useHandOverlap).
        setFailed(settled);
        lastRefusal.current = SAY.overlapMeanwhile;
        if (here()) setNotice({ text: SAY.overlapMeanwhile, tone: "warning" });
        setAnnouncement(SAY.overlapMeanwhile);
        await read();
        return false;
      }
      if (result.outcome === "stale") {
        setFailed(settled);
        lastRefusal.current = SAY.stale;
        if (after.kind === "undo") pauseUndo(command.page.page, unconfirmedUndo(command, after));
        if (here()) setNotice({ text: SAY.stale, tone: "warning" });
        const next = await read();
        // A stroke or a zone an earlier command already wrote (its answer lost, then sent again): the page read again
        // carries it.
        // Of its kind: a length the poste kept from when it was in metres is no surface saved, whatever its points; and
        // this member's: another's same outline is a zone measured, shown blocked (handFillTaken).
        const added = command.gestures[0];
        const live = next?.pages.find((entry) => entry.page === command.page.page)?.traces ?? [];
        if ((after.kind === "trace" || after.kind === "fill") && added?.type === "add" && live.some((trace) => trace.itemId === added.item_id
          && (trace.id === added.id || (trace.createdBy === next?.viewerId && trace.kind === added.kind && sameTrace(trace.points, added.points))))) {
          if (after.kind === "trace") setDraft((current) => (current.page === command.page.page ? { ...current, points: [] } : current));
          else setFill((current) => (current?.page === command.page.page ? null : current));
          if (here()) setNotice({ text: SAY.alreadySaved, tone: "neutral" });
          setAnnouncement(SAY.alreadySaved);
        }
        return false;
      }
      reached.current.set(`${at}|${command.page.page}`, result.revision);
      setFailed(settled);
      const adds = command.gestures.flatMap((gesture) => (gesture.type === "add"
        ? [{ id: gesture.id, page: command.page.page, kind: gesture.kind, points: gesture.points, origin: gesture.origin }] : []));
      if (adds.length) setJustSaved((current) => [...current, ...adds]);
      if (after.kind === "trace") {
        setDraft((current) => (current.page === command.page.page ? { ...current, points: [] } : current));
        setAnnouncement(uiText("Tracé enregistré."));
      } else if (after.kind === "fill") {
        // The zone saved leaves the preview: the tracé drawn in its place is the poste's.
        setFill((current) => (current?.page === command.page.page ? null : current));
        setAnnouncement(SAY.fillSaved);
      } else if (after.kind === "undo") {
        // A retry only confirms this batch. The remaining ids need a fresh « Annuler » at the revision just read.
        const complete = after.through === after.ids.length;
        // The loop captured the original page and copy. A page turn does not cancel its remaining batches.
        if (!complete && !retrying) return true;
        const next = await read();
        if (latest.current.identity !== at) return false;
        const count = after.removedBefore + after.through;
        if (!here() || (!complete && !next)) {
          if (!complete) pauseUndo(command.page.page, { ids: after.ids.slice(after.through), removedBefore: count });
          return false;
        }
        // A replay confirms our own batch, not concurrent removals in the unsent tail.
        const live = new Set(next?.pages.find(row => row.page === command.page.page)?.traces.map(t => t.id));
        const undo = after.ids.slice(after.through).filter(id => next?.edit.allowed && live.has(id));
        const text = !undo.length
          ? uiFill(count > 1 ? uiText("{count} parcours retirés.") : uiText("{count} parcours retiré."), { count })
          : uiFill(uiText("{count} parcours retirés sur {total}. Vous pouvez annuler le reste."), { count, total: count + undo.length });
        if (undo.length) setNotice({ text, tone: "warning", undo, undoRemoved: count });
        setAnnouncement(text);
        return true;
      } else if (after.kind === "remove") {
        // Undone by « Rétablir », which lays the same line again for the poste.
        await read();
        if (here() && after.restore) setNotice({ text: after.said, tone: "neutral", restore: after.restore });
        setAnnouncement(after.said);
        return true;
      } else if (after.kind === "restore") {
        setAnnouncement(uiText("Tracé rétabli."));
      } else if (after.kind === "scale") {
        setScaleDraft((current) => ({ ...current, from: null, to: null }));
        setAnnouncement(command.gestures[0]?.type === "clear_scale" ? uiText("Échelle retirée.") : uiText("Échelle enregistrée."));
      }
      if (after.kind === "take") return true;
      const next = await read();
      // A tracé saved without a value (its page has no usable scale): said on the card, the page's scale offered beside.
      const added = after.kind === "trace" || after.kind === "fill" ? command.gestures[0] : null;
      // Read again, its value as the reader gives it; the read lost or dropped, as this screen derives it (endTake does
      // the same), so the tracé saved without a value is never left unsaid.
      const value = added?.type !== "add" ? null : next ? next.pages.find((entry) => entry.page === command.page.page)?.traces
        .find((trace) => trace.id === added.id)?.value : valueOf(added.points, added.kind);
      if (value && "refused" in value && here()) {
        const text = `${uiText(SAY.savedWithoutScale)} ${uiText(value.refused)}`;
        setNotice({ text, tone: "warning", scale: true, scaleTraceIds: added?.type === "add" ? [added.id] : [] });
        setAnnouncement(text);
      }
      return true;
    } catch (error) {
      if (latest.current.identity !== at) return false;
      if (isTakeoffApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408) {
        // A refusal: its sentence (the server's words: PLAN_TRACE_EDIT_REFUSALS or the scale's), nothing written.
        setFailed(settled);
        lastRefusal.current = error.message;
        if (here()) setNotice({ text: error.message, tone: "danger" });
        if (after.kind === "undo" || [403, 404, 409].includes(error.status)) await read();
        return false;
      }
      // Nothing is known of what happened: the very same command may be sent again. Held for the page it was sent on.
      lastRefusal.current = SAY.network;
      // Lost after the page turned: held for none, the page read again shows whether it was written.
      if (!here()) {
        if (after.kind === "undo") pauseUndo(command.page.page, unconfirmedUndo(command, after));
        void read();
        return false;
      }
      // The stroke or the zone it would save left meanwhile with its tool: no « Réessayer » to send it from another one;
      // the page read again shows whether it was written.
      if ((after.kind === "trace" || after.kind === "fill") && toolRef.current !== after.kind) {
        setNotice({ text: SAY.network, tone: "danger" });
        void read();
        return false;
      }
      // Held at once: what follows before the screen draws again (a take's end) reads it.
      const held = { command, after };
      failedRef.current = held;
      setFailed(held);
      if (after.kind === "undo") {
        await read();
        if (here() && failedRef.current === held) {
          setNotice({ text: uiText("Retrait non confirmé. Vérifiez la connexion puis réessayez."), tone: "danger", retry: true });
        }
      } else setNotice({ text: SAY.network, tone: "danger", retry: true });
      return false;
    } finally {
      if (latest.current.identity === at) setBusy(false);
    }
  }, [uiText, client, identity, pauseUndo, read, valueOf]);

  /** Every command goes through here: its coordinates rounded to 9 decimals (HAND_COORDINATE_DECIMALS). */
  const commandOf = useCallback((gestures: PlanTraceGesture[], accepted: HandOverlapAccepted = []): PlanTraceCommand | null => {
    const pageNow = commandPage();
    // The overlaps the member kept « quand même », for the adds of this very command (a take sends them in batches).
    const ids = new Set(gestures.flatMap((gesture) => (gesture.type === "add" ? [gesture.id] : [])));
    const kept = accepted.filter((entry) => ids.has(entry.id));
    return pageNow ? roundPlanTraceCommand({ command_version: 1, intent_key: newKey(), page: pageNow, seen_revision: revisionOf(page),
      gestures, ...(kept.length ? { overlaps_accepted: kept } : {}) }) : null;
  }, [commandPage, page, revisionOf]);

  const send = useCallback((gestures: PlanTraceGesture[], after: After, accepted: HandOverlapAccepted = []) => {
    const command = busy ? null : commandOf(gestures, accepted);
    if (!command) return false;
    void run(command, after);
    return true;
  }, [busy, commandOf, run]);
  /**
   * Adds kept through the overlap check (useHandOverlap): sent as they are, cut, or kept « quand même ». A choice made
   * later sends with the screen as it is then (its revision, whether a command is under way).
   */
  const gate = overlap.gate;
  const sendRef = useRef(send);
  sendRef.current = send;
  const commandRef = useRef(commandOf);
  commandRef.current = commandOf;
  const sendAdds = useCallback((after: After): HandOverlapGo => (adds, accepted) => {
    sendRef.current(adds, after, accepted);
  }, []);

  /**
   * The end of a take, sent at once or retried: what it wrote and what it found already measured leave the selection,
   * the page is read again (the totals with it), and the notice says what was added with its total and « Annuler » for
   * all the take wrote. A take that stopped early never reads as a success: how many were taken out of how many, why it
   * stopped when known, and that the rest, still selected, is not measured. The view is the poste's on the whole plan:
   * read again whenever the take wrote, wherever the estimator turned meanwhile (the plan's total, « Retenir »); what
   * belongs to the page (the selection let go of, the notice, the announcement) only on the page the take was for.
   */
  const endTake = useCallback(async (record: Take, written: number, letGo: readonly PlanTracePoint[][], stoppedBy: string | null) => {
    if (latest.current.identity !== identity) return;
    const here = () => latest.current.identity === identity && pageRef.current === record.page;
    if (here()) followTool.letGo(letGo);
    const ids = record.adds.slice(0, written).map(({ id }) => id);
    const complete = written === record.adds.length;
    if (!ids.length) {
      if (stoppedBy && here()) setNotice((current) => current ?? { text: stoppedBy, tone: "danger" });
      return;
    }
    const next = await read();
    if (!here()) return;
    const values = next?.pages.find((entry) => entry.page === record.page)?.traces.filter((trace) => ids.includes(trace.id))
      .map((trace) => trace.value) ?? record.adds.slice(0, written).map(({ points }) => valueOf(points))
      .filter((value): value is PlanTraceValue => value !== null);
    const sum = values.length ? sumPlanTraceValues(values) : null;
    const total = sum && !("refused" in sum) ? formatHandQuantity(sum.total, HAND_MEASURE_UNIT.length) : uiText("Sans échelle");
    const skipped = record.skipped;
    // Facts joined by « · », each a message of its own.
    const text = complete ? [ids.length > 1 ? uiFill(uiText("{count} parcours ajoutés"), { count: ids.length }) : uiText("Parcours ajouté"), total,
      skipped ? uiFill(skipped > 1 ? uiText("{count} déjà mesurés, non repris") : uiText("{count} déjà mesuré, non repris"), { count: skipped }) : null]
      .filter(Boolean).join(" · ")
      : [uiFill(uiText("Prise arrêtée : {taken} parcours pris sur {count} · {total} ; le reste n’est pas mesuré."),
        { taken: ids.length, count: record.adds.length, total }), stoppedBy ? uiText(stoppedBy) : null].filter(Boolean).join(" ");
    // A batch lost to the network is held (run): « Réessayer » sends it again beside « Annuler » for what was written.
    // « Réessayer » only while the batch lost is still held (Escape may have let it go while the page was read again).
    const held = failedRef.current?.after.kind === "take" && failedRef.current.after.take === record;
    setNotice({ text, tone: complete ? "success" : "danger", undo: ids, ...(stoppedBy === SAY.network && held ? { retry: true } : {}),
      // Runs taken without a value: the page's scale is offered beside what was added.
      ...(sum && "refused" in sum ? { scale: true, scaleTraceIds: ids } : {}) });
    setAnnouncement(text);
  }, [uiText, followTool, identity, read, valueOf]);

  /** Runs taken from the printed strokes: one tracé each, in commands of at most 50; their total said with « Annuler ». */
  const take = useCallback(async (polylines: PlanTracePoint[][]) => {
    if (!target || busy || !polylines.length) return;
    const fresh = polylines.filter((points) => !takenBy(points));
    if (!fresh.length) {
      const taken = takenBy(polylines[0]!);
      if (taken) setSelectedId(taken.id);
      setNotice({ text: SAY.alreadyTaken, tone: "warning" });
      setAnnouncement(SAY.alreadyTaken);
      return;
    }
    const adds: PlanTraceAddGesture[] = fresh.map((points) => ({ type: "add" as const, id: newKey(), item_id: target.itemId,
      kind: "length" as const, origin: "drawing" as const, points }));
    const sources = new Map(adds.map((add, index) => [add.id, fresh[index]!]));
    // Through the overlap check: a run over a tracé already kept (another poste's, or this one's in part) waits for the
    // member's choice; the runs cut keep the run of the selection they come from.
    gate(adds, (sent, accepted, origins) => void (async () => {
      const record: Take = { page, adds: sent.map(({ id, points }) => ({ id, points })), skipped: polylines.length - fresh.length };
      let written = 0;
      for (const batch of inBatches(sent)) {
        // The screen as it is when the member chose: its revision now.
        const command = commandRef.current(batch, accepted);
        if (!command || !(await run(command, { kind: "take", ids: batch.map(({ id }) => id), take: record, through: written + batch.length }))) break;
        written += batch.length;
      }
      const stoppedBy = written === sent.length ? null : lastRefusal.current ?? SAY.noPage;
      // The runs not taken stay selected, so the estimator sees what is missing; those written or already measured leave.
      const rest = new Set(sent.slice(written).map((add) => sources.get(origins.get(add.id) ?? add.id)));
      await endTake(record, written, polylines.filter((points) => !rest.has(points)), stoppedBy);
    })());
  }, [busy, endTake, gate, page, run, takenBy, target]);

  const finish = useCallback(() => {
    if (!target || busy) return;
    if (toolRef.current === "pick") {
      // « Tracer puis choisir »: the stroke kept as it is, nothing written; the window asks what it is.
      if (picked) return;
      const laid = draft.page === page ? draft.points : [];
      const refused = handTraceProblem(pickMeasure, laid);
      if (refused) {
        setNotice({ text: refused, tone: "warning", stroke: true });
        setAnnouncement(refused);
        return;
      }
      setErased(null);
      setPicked({ page, kind: pickMeasure, points: [...laid], value: valueOf(laid, pickMeasure) });
      setAnnouncement(uiText("Tracé terminé : choisissez quoi en faire."));
      return;
    }
    // A stroke whose command met a lost answer is that command, sent again as it was (its tracé, its intention key).
    if (failed?.after.kind === "trace" && failed.command.page.page === page) {
      void run(failed.command, failed.after);
      return;
    }
    const points = draft.page === page ? draft.points : [];
    // Too short, or a shape the contract refuses (an outline that crosses itself): said here, the stroke kept as it is.
    const problem = handTraceProblem(measure, points);
    if (problem) {
      setNotice({ text: problem, tone: "warning", stroke: true });
      setAnnouncement(problem);
      return;
    }
    setFailed(null);
    gate([{ type: "add", id: newKey(), item_id: target.itemId, kind: measure, origin: "hand", points: [...points] }], sendAdds({ kind: "trace" }));
  }, [busy, draft, failed, gate, measure, page, picked, pickMeasure, run, sendAdds, target, uiText, valueOf]);

  /**
   * The zone shown on this page, if any; and why the poste already measures it here (handFillTaken: never saved twice).
   * Read again whenever the poste's tracés change under the zone shown. A save whose answer was lost is sent again
   * before this is looked at (confirmFill, « Réessayer »): the same command, never a second zone.
   */
  const fillHere = fill && fill.page === page ? fill : null;
  const fillTakenOf = useCallback((zone: { page: number; points: readonly PlanTracePoint[]; at: PlanTracePoint }) => (
    size ? handFillTaken(zone, traces.map((trace) => ({ page, shape: trace.shape })), size) : null), [page, size, traces]);
  const fillTaken = useMemo(() => (fillHere ? fillTakenOf(fillHere) : null), [fillHere, fillTakenOf]);
  /**
   * That reason said once it changes under the same zone (a surface removed, restored, or read again), never at the tap,
   * which says it: once a command under way is answered, after what it said (`before`: the count when it began);
   * after « stale » (a save made under another member's surface), in its notice too.
   */
  const fillSaid = useRef<{ fill: typeof fillHere; taken: typeof fillTaken; before: number | null }>({ fill: null, taken: null, before: null });
  const announced = useRef(spoken);
  announced.current = spoken;
  useEffect(() => {
    const said = fillSaid.current;
    if (busy) {
      said.before ??= announced.current.count;
      return;
    }
    const before = said.before;
    said.before = null;
    if (!fillHere || said.fill !== fillHere) {
      fillSaid.current = { fill: fillHere, taken: fillTaken, before: null };
      return;
    }
    if (said.taken === fillTaken) return;
    said.taken = fillTaken;
    const sentence = fillTaken ? HAND_FILL_TAKEN_SENTENCES[fillTaken] : SAY.fillFree;
    if (notice?.text === SAY.stale) {
      setNotice({ ...notice, text: `${SAY.stale} ${sentence}` });
      setAnnouncement(`${SAY.stale} ${sentence}`);
      return;
    }
    const own = before !== null && announced.current.count !== before ? announced.current.text : null;
    setAnnouncement(own ? `${own.replace(/\.$/, "")} · ${sentence}` : sentence);
  }, [busy, fillHere, fillTaken, notice]);

  /**
   * « Enregistrer la zone »: the zone shown, saved as a surface taken from the drawing; its command sent again as it was
   * when its answer was lost (its intention key), as « Terminer » does for a stroke.
   */
  const confirmFill = useCallback(() => {
    if (!target || busy || !fillHere) return;
    if (failed?.after.kind === "fill" && failed.command.page.page === page) {
      void run(failed.command, failed.after);
      return;
    }
    if (fillTaken) {
      setNotice({ text: HAND_FILL_TAKEN_SENTENCES[fillTaken], tone: "warning" });
      setAnnouncement(HAND_FILL_TAKEN_SENTENCES[fillTaken]);
      return;
    }
    setFailed(null);
    // Its own poste's surfaces refused it above (D88); another poste's are a warning the member decides.
    gate([{ type: "add", id: newKey(), item_id: target.itemId, kind: "surface", origin: "drawing", points: [...fillHere.points] }],
      sendAdds({ kind: "fill" }));
  }, [busy, failed, fillHere, fillTaken, gate, page, run, sendAdds, target]);

  /** How far apart two points of the page are on the screen, in CSS pixels. */
  const pixelsBetween = useCallback((a: PlanTracePoint, b: PlanTracePoint) => (size && shownFrame
    ? Math.hypot((a.x - b.x) * size.width, (a.y - b.y) * size.height) * scaleNow() : Infinity), [scaleNow, shownFrame, size]);

  const act = useCallback((given: PlanTracePoint | null, kind: HandMeasurePointer) => {
    if (!canEdit || !tool) return;
    // By the keyboard, the pointer; it starts at the middle of what the frame shows.
    const region = shownFrame?.visible();
    const point = given ?? pointer ?? (region ? { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } : null);
    if (!point || !shownFrame || !size) return;
    if (!given && !pointer) setPointer(point);
    // A tap is never lost without a word: while a command is saved, it is said.
    if (busy) {
      setNotice({ text: SAY.busy, tone: "neutral" });
      setAnnouncement(SAY.busy);
      return;
    }
    if (tool === "follow" || tool === "fill") {
      // A printed label is read without the page's strokes: noted before they are waited for or refused.
      if (tool === "follow") followTool.noteTap(point);
      if (pageStrokes.status === "reading" || pageStrokes.status === "idle") {
        setWaiting({ page, point, kind, tool });
        setNotice({ text: SAY.tapWaits, tone: "neutral" });
        setAnnouncement(SAY.tapWaits);
        return;
      }
      if (pageStrokes.status === "refused") {
        setNotice(strokesRefused(tool, pageStrokes));
        return;
      }
      if (tool === "fill") {
        // The zone the drawing closes round the tap, on the page as shown (strokes read at another size are refused).
        // Shown, never saved here: what a leak through an open door took is seen on the plan before « Enregistrer la zone ».
        const found = drawnSurfaceAt(point, shownFrame.size, pageStrokes.index.strokes);
        abandonFailed(["fill"]);
        if (!found.ok) {
          setFill(null);
          setNotice({ text: found.reason, tone: "warning", manual: true });
          setAnnouncement(found.reason);
          return;
        }
        // What the last command said goes, unless it still offers to act on it (another gesture's « Réessayer », an undo).
        setNotice((current) => (current?.undo?.length || current?.restore || current?.retry ? current : null));
        const zone = { page, points: found.shape.points, at: point };
        setFill(zone);
        const value = valueOf(found.shape.points, "surface");
        // A zone that may not be saved is said so with it, not on Enter only: its outline is then no longer to check.
        const taken = fillTakenOf(zone);
        setAnnouncement([SAY.fillFound, value ? "refused" in value ? uiText("Sans échelle") : formatPlanTraceValue(value) : SAY.fillValueLater,
          taken ? HAND_FILL_TAKEN_SENTENCES[taken] : SAY.fillCheck].join(" · "));
        return;
      }
      const pageSize = pageStrokes.index.strokes.pageSize;
      followTool.tap(toPagePoint(point, pageSize), screenToleranceInPoints(handPickTolerancePx(kind), scaleNow()), (outcome) => {
        if (outcome.kind === "take") void take(followTool.shown?.polylines ?? []);
        else if (outcome.kind === "said") {
          setNotice({ text: outcome.sentence, tone: "neutral" });
          setAnnouncement(outcome.sentence);
        } else {
          setNotice(null);
          setAnnouncement(SAY.followSelected);
        }
      });
      return;
    }
    const at = snapped(point);
    if (tool === "scale") {
      if (!scaleDraft.from || scaleDraft.page !== page) {
        setScaleDraft({ page, from: at, to: null, view: scaleDraft.page === page ? scaleDraft.view : undefined });
        setAnnouncement(SAY.scaleSecondPoint);
      } else {
        setScaleDraft({ ...scaleDraft, to: at });
        setToolState(null);
        // Its real length is typed in the stroke card, where the member works; in the panel where no card is shown.
        if (!entryHostsRef.current) panel.set(true);
        setAnnouncement(SAY.scaleLength);
      }
      return;
    }
    // A tap on the last point laid ends the stroke, as one on the first point of a surface's outline (handTraceTap), by
    // the keyboard's pointer (Space) as by a hand's. Where the point would land counts as where it was pressed: caught on
    // the printed end a point already sits on, it is a tap on that point, so no vertex is ever laid twice in a row. A
    // hand's tap has its pointer's reach on the screen; the keyboard's pointer is exact and steps by whole points of the
    // page: it is on a point when it stands where that point was laid, at any zoom.
    const laid = draft.page === page ? draft.points : [];
    const away = (from: PlanTracePoint) => {
      const pixels = Math.min(pixelsBetween(point, from), pixelsBetween(at, from));
      return given ? pixels : pixels < scaleNow() / 2 ? 0 : Infinity;
    };
    // A stroke picked waits for the member's choice in its window: nothing more is laid on it.
    if (tool === "pick" && picked) return;
    const does = laid.length ? handTraceTap({ measure: strokeMeasure, laid: laid.length, toFirstPx: away(laid[0]!), toLastPx: away(laid.at(-1)!),
      pointer: kind }) : "lay";
    if (does === "end") finish();
    else if (does === "short") {
      setNotice({ text: HAND_MEASURE_WORDS[strokeMeasure].tooFewPoints, tone: "warning", stroke: true });
      setAnnouncement(HAND_MEASURE_WORDS[strokeMeasure].tooFewPoints);
    }
    if (does !== "lay") return;
    abandonFailed(["trace"], false);
    setNotice(strokeChanged);
    setDraft((current) => ({ page, points: [...(current.page === page ? current.points : []), at] }));
    setAnnouncement(uiText("Point posé."));
  }, [uiText, abandonFailed, busy, canEdit, draft, fillTakenOf, finish, followTool, page, pageStrokes, panel, picked, pixelsBetween, pointer, scaleNow,
    scaleDraft, shownFrame, size, snapped, strokeMeasure, take, tool, valueOf]);

  // The tap made while the strokes were read, once they are: taken, or answered by their refusal; dropped with its tool.
  useEffect(() => {
    if (!waiting) return;
    if (waiting.page !== page || tool !== waiting.tool) setWaiting(null);
    else if (pageStrokes.status === "read") {
      setWaiting(null);
      setNotice(null);
      act(waiting.point, waiting.kind);
    } else if (pageStrokes.status === "refused") {
      setWaiting(null);
      setNotice(strokesRefused(waiting.tool, pageStrokes));
    }
  }, [act, page, pageStrokes, tool, waiting]);

  // The page's strokes found unreadable while « Remplir une zone » is on, or asked before the scale: it goes off, or is
  // no longer asked, as it would not have come on; why is said, with « Tracer une surface » offered.
  useEffect(() => {
    if (!fillRefusal || (tool !== "fill" && scaleFirst !== "fill")) return;
    if (tool === "fill") applyTool(null);
    // Asked before the scale: no longer asked, the scale left to be posed on its own.
    else setScaleFirst(null);
    setNotice({ text: fillRefusal, tone: "warning", manual: true });
    setAnnouncement(fillRefusal);
  }, [applyTool, fillRefusal, scaleFirst, tool]);

  /** A change asked while a command is saved is not made: said, never dropped (the stroke being saved stays as sent). */
  const sayBusy = useCallback(() => {
    setNotice({ text: SAY.busy, tone: "neutral" });
    setAnnouncement(SAY.busy);
  }, []);

  const undoVertex = useCallback(() => {
    if (busy) {
      sayBusy();
      return;
    }
    if (tool === "scale") {
      setScaleDraft((current) => ({ ...current, from: null, to: null }));
      return;
    }
    // A zone found is no stroke: no point to take back (Escape or « Annuler » lets it go); nor a stroke picked, in its window.
    if (tool === "fill" || (tool === "pick" && picked)) return;
    abandonFailed(["trace"], false);
    setNotice(strokeChanged);
    setDraft((current) => ({ page, points: current.page === page ? current.points.slice(0, -1) : [] }));
    setAnnouncement(uiText("Dernier point annulé."));
  }, [uiText, abandonFailed, busy, page, picked, sayBusy, tool]);

  const cancelStroke = useCallback(() => {
    if (busy) {
      sayBusy();
      return;
    }
    setDraft({ page, points: [] });
    setPicked(null);
    setFill(null);
    const on = toolRef.current;
    setScaleDraft((current) => ({ page, from: null, to: null, view: on === "scale" && current.page === page ? current.view : undefined }));
    abandonFailed(on === "fill" ? ["fill"] : on === "follow" ? ["take"] : on === "trace" ? ["trace"] : []);
    setNotice(strokeChanged);
    followTool.clear();
    setAnnouncement(uiText(toolRef.current === "fill" ? "Zone annulée." : "Tracé annulé."));
  }, [uiText, abandonFailed, busy, followTool, page, sayBusy]);

  const overlapShown = overlap.shown;
  const escape = useCallback(() => {
    // An overlap's warning first: the stroke, the zone or the selection stays as it was.
    if (overlapShown) {
      overlapShown.cancel();
      return;
    }
    if (((tool === "trace" || tool === "pick") && draft.page === page && draft.points.length) || (tool === "scale" && scaleDraft.from)
      || (tool === "follow" && followTool.selection) || (tool === "fill" && fill?.page === page)) {
      cancelStroke();
      return;
    }
    setScaleFirst(null);
    setToolAsked(null);
    applyTool(null);
  }, [applyTool, cancelStroke, draft, fill, followTool.selection, overlapShown, page, scaleDraft.from, tool]);

  const remove = useCallback((id: string) => {
    if (!canEdit) return;
    if (busy) {
      sayBusy();
      return;
    }
    const trace = traces.find((entry) => entry.id === id);
    setSelectedId((current) => (current === id ? null : current));
    const said = trace?.value && !("refused" in trace.value) ? uiFill(uiText("Tracé retiré · {value}"), { value: formatPlanTraceValue(trace.value) })
      : uiText("Tracé retiré.");
    send([{ type: "remove", id }], { kind: "remove", restore: trace && (trace.shape.kind === "length" || trace.shape.kind === "surface")
      ? { kind: trace.shape.kind, origin: trace.origin, points: [...trace.shape.points] } : null, said });
  }, [uiText, busy, canEdit, sayBusy, send, traces]);

  /** « Annuler » the runs just added (removed in commands of 50), or « Rétablir » the tracé just removed. */
  const undoNotice = useCallback(() => {
    const current = notice;
    if (!current || !target || busy || !canEdit) return;
    setNotice(null);
    if (current.restore) {
      gate([{ type: "add", id: newKey(), item_id: target.itemId, kind: current.restore.kind, origin: current.restore.origin,
        points: current.restore.points }], sendAdds({ kind: "restore" }));
      return;
    }
    const live = new Set(traces.map(trace => trace.id));
    const ids = current.undo?.filter(id => live.has(id));
    if (!ids?.length) return;
    abandonFailed(["take"], false);
    void (async () => {
      let through = 0;
      for (const batch of inBatches(ids)) {
        const command = commandOf(batch.map((id) => ({ type: "remove" as const, id })));
        through += batch.length;
        if (!command || !(await run(command, { kind: "undo", ids, through, removedBefore: current.undoRemoved ?? 0 }))) return;
      }
    })();
  }, [abandonFailed, busy, canEdit, commandOf, gate, notice, run, sendAdds, target, traces]);

  /**
   * The tool asked before the scale (scaleFirst), turned on once the scale is written, by a dimension, the title block's
   * ratio or « Réessayer »: the request standing then, only if the member is still on the poste, copy and page it was
   * posed for. The tool left meanwhile lets it go; another tool asked meanwhile is the one that goes on. Whether one did.
   */
  const scaleFirstRef = useRef(scaleFirst);
  scaleFirstRef.current = scaleFirst;
  const resumeAfterScale = useCallback((asked: { identity: string | null; page: number }) => {
    const pending = scaleFirstRef.current;
    if (!pending || !stillAsked(asked)) return false;
    setScaleFirst(null);
    applyTool(pending);
    return true;
  }, [applyTool, stillAsked]);

  const setScale = useCallback(async (length: number, unit: "m" | "cm" | "mm") => {
    const { from, to } = scaleDraft;
    // Both ends on the page shown, the scale written for it: never another page's points.
    if (scaleDraft.page !== page) return SAY.scaleOtherPage;
    if (!from || !to || !size) return SAY.scaleHelp;
    if (!(length > 0)) return HAND_SCALE_TYPED_REFUSALS.length;
    if (scaleFrozen) return SAY.scaleFrozen;
    if (scaleDraft.view && planTraceView(basisScale, size, { kind: "length", points: [from, to] }) !== scaleDraft.view.index) {
      return `Pointez les deux extrémités d’une cote dans « ${scaleDraft.view.title} ».`;
    }
    const posed = handScaleDenominator({ from, to, length, unit }, size);
    if ("sentence" in posed) return posed.sentence;
    const command = busy ? null : commandOf([{ type: "set_scale", from, to, length, unit }]);
    if (!command) return busy ? SAY.busy : SAY.noPage;
    const asked = { identity, page };
    void run(command, { kind: "scale" }).then((applied) => {
      if (applied) resumeAfterScale(asked);
    });
    return null;
  }, [basisScale, busy, commandOf, identity, page, resumeAfterScale, run, scaleDraft, scaleFrozen, size]);

  const clearScale = useCallback(() => {
    if (canEdit && !scaleFrozen) send([{ type: "clear_scale" }], { kind: "scale" });
  }, [canEdit, scaleFrozen, send]);

  /**
   * The title block's ratio posed in one gesture: the same set_scale as a dimension pointed (the command's contract
   * checks it with handScaleDenominator; the database refuses it on a page a sent poste froze). It is offered only where
   * it serves (cartoucheHandScale): on a contradicted page planTraceScale would ignore a hand scale anyway. Once it is
   * written, on the page and poste it was asked for, the tool asked first goes on, or pointing a dimension, if on, stops.
   */
  const applyCartoucheScale = useCallback(() => {
    if (!cartouche) return;
    if (busy) {
      sayBusy();
      return;
    }
    const command = commandOf([{ type: "set_scale", ...cartouche.hand }]);
    if (!command) return;
    const asked = { identity, page };
    const said = uiFill(uiText("Échelle {ratio} du cartouche posée : les tracés de cette page ont leur valeur."), { ratio: cartouche.ratio });
    void run(command, { kind: "scale" }).then((applied) => {
      if (!applied || !stillAsked(asked)) return;
      if (!resumeAfterScale(asked) && toolRef.current === "scale") applyTool(null);
      setNotice({ text: said, tone: "success" });
      setAnnouncement(said);
    });
  }, [applyTool, busy, cartouche, commandOf, identity, page, resumeAfterScale, run, sayBusy, stillAsked, uiText]);

  const retry = useCallback(() => {
    if (!failed || busy) return;
    const { command, after } = failed;
    const asked = { identity, page: command.page.page };
    void run(command, after, true).then((applied) => {
      // A batch of a take, retried and written: the take ends as if it had been sent at once up to there (the batches
      // after it were never sent: they stay selected, not measured). Failing again, it is held as before.
      if (applied && after.kind === "take") {
        void endTake(after.take, after.through, after.take.adds.slice(0, after.through).map(({ points }) => points), null);
      }
      // A scale posed first, sent again and written: the tool asked before it goes on, as at once.
      if (applied && after.kind === "scale" && command.gestures[0]?.type === "set_scale") resumeAfterScale(asked);
    });
  }, [busy, endTake, failed, identity, resumeAfterScale, run]);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    const trace = id ? traces.find((entry) => entry.id === id) : null;
    // The plan centres on where the tracé's value sits: halfway along a length, at a surface's centre of area.
    if (trace && trace.shape.kind === "surface") shownFrame?.centre(surfaceCentre(trace.shape.points));
    else if (trace && trace.shape.kind === "length" && size) shownFrame?.centre(halfwayAlong(trace.shape.points, size).point);
  }, [shownFrame, size, traces]);

  /**
   * « Tracer puis choisir »: the stroke picked laid as a tracé of the poste chosen, by the same command as any add. A
   * revision moved meanwhile is read again and the add sent once more on it (an add already written is recognised by
   * its identity); a lost answer keeps the very command, sent again as it was for the same poste (never twice). An
   * overlap with a tracé kept on the page, or a refusal, writes nothing and says why: the stroke stays for another choice.
   */
  const pickFailed = useRef<{ itemId: string; command: PlanTraceCommand } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const attachPicked = useCallback(async (to: string): Promise<TracePickAttach> => {
    const held = picked;
    if (!held || held.page !== page) return { ok: false, message: uiText("Ce tracé n’est plus sur la page affichée.") };
    if (busy) return { ok: false, message: SAY.busy };
    const at = identity;
    const reuse = (fresh: PlanTracesView | null): TracePickAttach | null => {
      if (!held.pipe || !appliedPipeTrace(fresh, to, page, held.points)) return null;
      pickFailed.current = null;
      if (latest.current.identity === at) {
        setPicked(null);
        setAnnouncement("Tracé déjà appliqué sur ce poste.");
      }
      return { ok: true, view: fresh };
    };
    if (held.pipe && appliedPipeTrace(viewRef.current, to, page, held.points)) {
      const fresh = await read();
      if (latest.current.identity !== at) return { ok: false, message: SAY.stale };
      return reuse(fresh) ?? { ok: false, message: "Le tracé appliqué a changé. Vérifiez le plan avant de le retenir." };
    }
    let command = pickFailed.current?.itemId === to ? pickFailed.current.command : commandOf([{ type: "add", id: newKey(), item_id: to,
      kind: held.kind, origin: held.pipe ? "drawing" : "hand", points: [...held.points] }]);
    if (!command) return { ok: false, message: SAY.noPage };
    const added = command.gestures[0]!.type === "add" ? command.gestures[0]!.id : "";
    setBusy(true);
    const done = async (): Promise<TracePickAttach> => {
      pickFailed.current = null;
      if (latest.current.identity === at) {
        if (to === itemId) setJustSaved((current) => [...current, { id: added, page: held.page, kind: held.kind, points: held.points, origin: held.pipe ? "drawing" : "hand" }]);
        setDraft((current) => (current.page === held.page ? { ...current, points: [] } : current));
        setPicked(null);
        setAnnouncement(uiText("Tracé ajouté."));
      }
      return { ok: true, view: await read() };
    };
    try {
      for (let attempt = 0; ; attempt += 1) {
        const result = await client.edit(command);
        if (result.outcome === "applied" || result.outcome === "replayed") {
          reached.current.set(`${at}|${command.page.page}`, result.revision);
          return await done();
        }
        if (result.outcome === "overlap") {
          const existing = held.pipe ? reuse(await read()) : null;
          if (existing) return existing;
          pickFailed.current = null;
          const names = [...new Set((result.overlaps ?? []).flatMap((entry) => entry.with.map((other) => other.itemId)))]
            .map((id) => viewRef.current?.postes[id] ?? uiText("un autre poste"));
          return { ok: false, message: uiFill(uiText("Ce tracé recouvre un tracé déjà retenu sur cette page ({postes}) : rien n’est enregistré."),
            { postes: names.map((name) => `« ${name} »`).join(", ") }) };
        }
        // Stale: the page moved since it was read. Read again: written already, or sent once more on the revision now.
        const next = await read();
        const pageNow = next?.pages.find((entry) => entry.page === command!.page.page) ?? null;
        if (pageNow?.traces.some((trace) => trace.id === added)) return await done();
        const existing = reuse(next);
        if (existing) return existing;
        if (attempt > 0 || !next) {
          pickFailed.current = null;
          return { ok: false, message: SAY.stale };
        }
        command = { ...command, intent_key: newKey(), seen_revision: pageNow?.revision ?? 0,
          page: { ...command.page, geometry: pageNow?.geometry ?? command.page.geometry } };
      }
    } catch (error) {
      if (isTakeoffApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408) {
        pickFailed.current = null;
        if ([403, 404, 409].includes(error.status)) void read();
        return { ok: false, message: error.message };
      }
      pickFailed.current = { itemId: to, command };
      return { ok: false, message: SAY.network };
    } finally {
      if (latest.current.identity === at) setBusy(false);
    }
  }, [busy, client, commandOf, identity, itemId, page, picked, read, uiText]);
  /** « Effacer », Escape or the window closed: nothing written; « Rétablir » for a few seconds lays the stroke again. */
  const erasePicked = useCallback(() => {
    if (!picked) return;
    pickFailed.current = null;
    setErased(picked);
    setPicked(null);
    setDraft({ page, points: [] });
    setAnnouncement(TRACE_PICK_SENTENCES.erased);
  }, [page, picked]);
  useEffect(() => {
    if (!erased) return;
    const timer = setTimeout(() => setErased(null), 8000);
    return () => clearTimeout(timer);
  }, [erased]);
  const restorePicked = useCallback(() => {
    if (!erased || erased.page !== page) return;
    if (toolRef.current !== "pick") applyTool("pick");
    setPickChoice(erased.kind);
    setDraft({ page, points: [...erased.points] });
    setPicked(erased);
    setErased(null);
    setAnnouncement(TRACE_PICK_SENTENCES.restored);
  }, [applyTool, erased, page]);
  const pickUnavailable = planAreas?.length ? "Pour prendre en compte le contour validé, mesurez le poste ouvert puis retenez son total."
    : canEdit || (readLazily && !pickAsked) ? null : tracePickUnavailableReason({ outside: null, status, readOnly,
    pointingBlocked, planSent: frozen }) ?? TRACE_PICK_SENTENCES.noPage;
  // The tool asked before the tracés were read: on once they are, or why not said.
  useEffect(() => {
    if (!pickAsked || status === "loading" || probing) return;
    setPickAsked(false);
    if (canEdit) askTool("pick", false);
    else if (pickUnavailable) {
      setNotice({ text: pickUnavailable, tone: "neutral" });
      setAnnouncement(pickUnavailable);
    }
  }, [askTool, canEdit, pickAsked, pickUnavailable, probing, status]);

  const draftPoints = draft.page === page ? draft.points : [];
  const followShown = followTool.shown;
  const surfaceAt = useMemo(() => strokeMeasure === "surface" && basisSize && draft.points.length >= 2
    ? previewSurface(draft.points, { size: basisSize, scale: basisScale, hand }) : null,
  [strokeMeasure, basisSize, basisScale, hand, draft.points]);
  // Near a closing vertex the value shown is the outline as laid. It is the same at every move there.
  const laidValue = useMemo(() => surfaceAt ? surfaceAt(null) : valueOf(draft.points, strokeMeasure),
    [draft.points, strokeMeasure, surfaceAt, valueOf]);
  const readTip = (hovered: PlanTracePoint | null, hoveredBy: HandMeasurePointer, points: PlanTracePoint[] | null): HandTip => {
    const tipCaught = (tool === "trace" || tool === "pick" || tool === "scale") && hovered && !picked ? catchAt(hovered) : null;
    // The tip over the first or the last point of an outline, where a tap would close it and lay nothing (a mouse rests
    // there after each click, a pen where it lifted): the outline reads as it would be saved, not with that point twice.
    const tipCloses = strokeMeasure === "surface" && hovered !== null && draftPoints.length > 0 && handTraceTap({ measure: strokeMeasure,
      laid: draftPoints.length, toFirstPx: pixelsBetween(hovered, draftPoints[0]!), toLastPx: pixelsBetween(hovered, draftPoints.at(-1)!),
      pointer: hoveredBy }) !== "lay";
    const next = (tool === "trace" || (tool === "pick" && !picked)) && hovered && draftPoints.length && !tipCloses
      ? tipCaught?.point ?? hovered : null;
    const tip = next ? [...draftPoints, next] : draftPoints;
    const draftValue = !next ? laidValue : surfaceAt ? surfaceAt(next) : valueOf(tip, strokeMeasure);
    // A run already taken has its own tracé and chip.
    const preview = points && !takenBy(points) ? { points, value: valueOf(points) } : null;
    return { draft: tip, draftValue, preview, caught: tipCaught };
  };
  const followValue = useMemo(() => {
    const values = (followShown?.polylines ?? []).map((points) => valueOf(points)).filter((value): value is PlanTraceValue => value !== null);
    if (!values.length) return null;
    const sum = sumPlanTraceValues(values);
    const valued = values.find((value): value is Extract<PlanTraceValue, { measure: "length"; metres: number }> => "metres" in value);
    return "refused" in sum || !valued ? values[0]! : { ...valued, metres: sum.total };
  }, [followShown, valueOf]);

  // What the page can still hold at most (the view leaves out ink and notes, so the room is never under-said): a
  // selection beyond it is told on the card before the take.
  const room = useMemo(() => (pageView ? {
    traces: Math.max(0, PLAN_TRACE_LIMITS.tracesPerPage - pageView.traces.length),
    points: Math.max(0, PLAN_TRACE_LIMITS.pagePoints - pageView.traces.reduce((sum, trace) => sum + trace.points.length, 0)),
  } : null), [pageView]);

  const summary = useMemo(() => handMeasureSummary(view, itemId, measure, page), [itemId, measure, page, view]);
  // The shared bands of its sheets leave out of the total what another sheet counts (shared-bands), and say it.
  const banded = useHandBandExclusion(view, itemId, measure, summary.total, planAreas);

  const evidencedRetain = usePipeRetainProof(retain, view, itemId, shownFrame, identity, page);

  // The same provider with or without a target: a target arriving (the plan resolved) or leaving must not change the
  // element around the screen, which would mount everything under it again (an open fold closes, the plan redraws, the
  // focus drops): the children keep the same place among the provider's, whatever follows them.
  const content = <HandTipScope owner={target && tool ? `${identity}|${page}|${tool}` : null} read={readTip}
    previewAt={tool === "follow" && !followShown && index && shownFrame ? followTool.previewAt : null}
    pageSize={index?.strokes.pageSize} scaleNow={scaleNow}>{children}</HandTipScope>;
  if (!target) return <HandMeasuresContext.Provider value={null}>{content}{null}{null}</HandMeasuresContext.Provider>;
  const value: HandMeasuresContextValue = {
    status, pickOnly, itemId, unit: target.unit, measure, gestures,
    pick: { unavailable: pickUnavailable, measure: pickMeasure, setMeasure: (next) => {
      // Another measure is another stroke: what was laid goes.
      if (next !== pickMeasure && toolRef.current === "pick") setDraft({ page, points: [] });
      setPickChoice(next);
    }, preparePipe: () => setPickWanted(true), pipeValue: valueOf,
    stagePipe: (points, pipe) => {
      if (!canEdit || pickUnavailable || tool || picked || busy || draftPoints.length || failed || probing) return false;
      const value = valueOf(points);
      if (pipe.action === "retain" && (!value || "refused" in value)) return false;
      pickFailed.current = null;
      setErased(null);
      setPicked({ page, kind: "length", points, value, pipe });
      return true;
    }, picked, attach: attachPicked, erase: erasePicked, erased: Boolean(erased), restore: restorePicked,
      reread: () => read() }, page, view, pageView, traces, frame: shownFrame, setFrame, canEdit, readOnly, frozen, pointingBlocked,
    tool, setTool, draft: draftPoints, laid: draftPoints.length, pointer, movePointer: setPointer, act,
    finish, undoVertex, escape,
    cancelStroke, snap, setSnap, strokes: pageStrokes, retryStrokes, scaleOffer, poseScale,
    scaleDraft: scaleDraft.page === page ? scaleDraft : { page, from: null, to: null }, scaleFrozen, setScale, clearScale,
    cartoucheScale: cartouche ? { ratio: cartouche.ratio } : null, applyCartoucheScale, scaleEntryInCard: entryHosts > 0, hostScaleEntry,
    cancelScale: () => {
      setScaleDraft({ page, from: null, to: null });
      if (tool === "scale") applyTool(null);
      setScaleFirst(null);
    },
    follow: {
      shown: followShown, value: followValue, room, tappedAt: followTool.tappedAt,
      take: () => void take(followShown?.polylines ?? []),
      nextCandidate: followTool.nextCandidate, toggleAxis: followTool.toggleAxis, nextPath: followTool.nextPath,
      sameStyle: () => void followTool.sameStyle().then((refusal) => {
        if (refusal) setNotice({ text: refusal, tone: "warning" });
      }),
      back: followTool.back, clear: followTool.clear,
    },
    fill: {
      shown: fillHere ? { points: fillHere.points } : null, value: fillHere ? valueOf(fillHere.points, "surface") : null, taken: fillTaken,
      refusal: fillRefusal, confirm: confirmFill,
      clear: () => {
        setFill(null);
        abandonFailed(["fill"]);
      },
    },
    scaleFirst, declineScale, overlap: overlapShown,
    ...summary, total: banded.total, excluded: banded.excluded, showPage, selectedId, select, remove, askRemove: setRemoving, undoNotice, notice,
    dismissNotice: () => setNotice(null), retry,
    inform: (text) => { setNotice({ text, tone: "neutral" }); setAnnouncement(text); },
    readAgain: () => {
      setStatus((current) => (current === "error" ? "loading" : current));
      setAttempt((count) => count + 1);
      forgetFailedProbes();
    },
    busy, settling: busy || reading > 0, announcement, panel, retain: evidencedRetain ?? null,
  };
  const removed = removing ? traces.find((trace) => trace.id === removing) ?? null : null;
  return (
    <HandMeasuresContext.Provider value={value}>
      {content}
      {/* One live region, always there: what a gesture did is said with or without a tool on. */}
      <p role="status" aria-live="polite" className="sr-only" data-testid="mesures-main-annonce">{uiText(announcement)}</p>
      {removed ? <HandMeasuresRemoveDialog trace={removed} number={traces.indexOf(removed) + 1} onClose={() => setRemoving(null)}
        onConfirm={() => { setRemoving(null); remove(removed.id); }} /> : null}
    </HandMeasuresContext.Provider>
  );
}

/** Keep the changing pointer below the main context. A page or tool change discards the old tip without
 * remounting the workspace (including its PDF). The next point is still resolved from the actual tap or lift. */
function HandTipScope({ owner, read, previewAt, pageSize, scaleNow, children }: {
  pageSize?: { width: number; height: number };
  owner: string | null;
  read: (point: PlanTracePoint | null, by: HandMeasurePointer, points: PlanTracePoint[] | null) => HandTip;
  previewAt: ReturnType<typeof useHandFollow>["previewAt"] | null;
  scaleNow: () => number;
  children: ReactNode;
}) {
  const [tip, setTip] = useState<{ owner: string; point: PlanTracePoint; by: HandMeasurePointer } | null>(null);
  if (tip && tip.owner !== owner) setTip(null);
  // Following reads the exact pick at every pointer position, but its consumers
  // only draw a polyline. Do not publish a blank tip between identical answers.
  const scope = useMemo(() => ({ owner, previewAt }), [owner, previewAt]);
  const active = useRef(scope);
  const pending = useRef<(() => void) | undefined>(undefined);
  const [answer, setAnswer] = useState<{
    scope: typeof scope; tolerance: number; points: PlanTracePoint[];
  } | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => {
      pending.current?.();
      pending.current = undefined;
    };
  }, [scope]);
  // A stroke index arriving must not cancel a queued snap for a different tool.
  const moveTip = useCallback((point: PlanTracePoint | null, by: HandMeasurePointer = "mouse") => {
    setTip(owner && point ? { owner, point, by } : null);
  }, [owner]);
  const moveFollow = useCallback((point: PlanTracePoint | null) => {
    if (active.current !== scope) return;
    pending.current?.();
    pending.current = undefined;
    if (!previewAt || !point || !owner || !pageSize) {
      setAnswer(null);
      return;
    }
    const tolerance = screenToleranceInPoints(handPickTolerancePx("mouse"), scaleNow());
    // Drop a trace as soon as the pointer leaves it. Proximity is only a guard
    // while waiting for the worker, never a shortcut for the pick at a junction.
    setAnswer(prior => prior?.scope === scope && prior.tolerance === tolerance &&
      distanceToPlanTrace({ kind: "length", points: prior.points }, toPagePoint(point, pageSize), pageSize) <= tolerance
      ? prior : null);
    pending.current = previewAt(point, tolerance, points => {
      if (active.current !== scope) return;
      setAnswer(prior => !points ? null : prior?.scope === scope && prior.tolerance === tolerance && sameTrace(prior.points, points)
        ? prior : { scope, tolerance, points });
    });
  }, [owner, pageSize, previewAt, scaleNow, scope]);
  // A stationary pointer can already be on the plan when its strokes arrive.
  // Consume that last tip just once, and never replay it after leaving the tool.
  useLayoutEffect(() => {
    if (previewAt && tip && tip.owner === owner) {
      moveFollow(tip.point);
      setTip(null);
    }
  }, [moveFollow, owner, previewAt, tip]);
  if (answer && answer.scope !== scope) setAnswer(null);
  // A queued animation frame still belongs to the same page and tool if
  // loading finishes or the frame's scale reader is replaced in the meantime.
  const latest = useRef(previewAt ? moveFollow : moveTip);
  useLayoutEffect(() => { latest.current = previewAt ? moveFollow : moveTip; }, [moveFollow, moveTip, previewAt]);
  const hover = useCallback((point: PlanTracePoint | null, by: HandMeasurePointer = "mouse") => {
    if (active.current.owner === owner) latest.current(point, by);
  }, [owner]);
  const shown = !previewAt && tip?.owner === owner ? tip : null;
  const points = previewAt && answer?.scope === scope &&
    answer.tolerance === screenToleranceInPoints(handPickTolerancePx("mouse"), scaleNow()) ? answer.points : null;
  return <HandTipContext.Provider value={{ ...read(shown?.point ?? null, shown?.by ?? "mouse", points), hover }}>
    {children}
  </HandTipContext.Provider>;
}
