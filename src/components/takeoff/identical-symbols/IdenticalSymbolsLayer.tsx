"use client";

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { errorMessageOr } from "@/components/takeoff/error-message";
import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { usePlanShapes } from "@/components/takeoff/plan-shapes/planShapesContext";
import { SYMBOL_TOOL_KEY, type ItemDetailPageFrame, type PlanTap } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PlanRectangle } from "@/components/takeoff/item-detail/PlanRectangle";
import { Button } from "@/components/ui/button";
import { bareKeyMayDecide, WorkspaceCanvasBar, WorkspaceCanvasBarButton, WorkspaceToolbarText } from "@/components/workspace";
import { callTakeoffApi } from "@/lib/takeoff/client-http";
import {
  IDENTICAL_SYMBOLS_LIMITS, identicalSymbolsResponseSchema, type IdenticalSymbolsRequest, type IdenticalSymbolsResponse,
} from "@/lib/takeoff/identical-symbols-contracts";
import { IDENTICAL_SYMBOLS_COLOR_TOKENS } from "@/lib/takeoff/identical-symbols-display";
import { identicalSymbolAt, identicalSymbolsOffscreen, identicalSymbolsShown } from "@/lib/takeoff/identical-symbols-view";

import { IdenticalSymbolsDisplayPicker, useIdenticalSymbolsDisplay } from "./IdenticalSymbolsDisplayPicker";
import { highlightedPage, IdenticalSymbolsHighlight } from "./IdenticalSymbolsHighlight";
import {
  identicalSymbolsDoubtPosition, identicalSymbolsEdgeLabel, identicalSymbolsLabels, identicalSymbolsNotice, identicalSymbolsPosition,
  identicalSymbolsSentence, identicalSymbolsWaiting,
} from "./identicalSymbolsWords";
import styles from "./IdenticalSymbols.module.css";

/**
 * « Symboles identiques » on the plan shown (poste detail, Atelier): the tool of the plan's toolbar (or its key, S) arms
 * it, the bar asking to touch a symbol; a tap on a symbol then highlights every identical symbol of the sheet, the tapped
 * one first; the bar counts them (a legend’s copies and the doubtful ones apart, never counted) and visits them one by
 * one, the doubtful last. With no tool busy, a tap on the plan does the same without arming it first. A viewing aid: it writes nothing, changes no quantity, places
 * no mark. Esc, « Fermer », the tool pressed again, another page or another plan leaves it; a tap beside the copies
 * clears them (the armed tool waits for the next symbol). Where nothing is recognised, or on a scan, the member frames the
 * symbol with the plan's rectangle. Only a plan whose attested copy is shown can be asked (frame.attested). The bar takes
 * the slot the toolbar lends it at the bottom of the plan (the search card folds meanwhile), or floats over the plan.
 *
 * One condition says whether the plan is free for a tap: `anotherPlanToolActive`. A tool added to the plan joins it.
 */

/** This tab: a newer tap here replaces the older one on the server; another tab or device keeps its own. */
const TAB = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : undefined;
const REQUEST_TIMEOUT_MS = 20_000;
/** A tap this close to a highlighted copy (as a share of the page's width, beyond the tap's own reach) visits it. */
const ON_A_COPY = 0.002;
/** The smallest side of a framed box the server reads (identical-symbols-contracts.ts). */
const MIN_BOX = 0.0005;

/**
 * `quiet`: a tap that finds nothing says nothing (a tap on an idle plan, a tap beside the copies shown); `barShown`: the
 * bar was there when it was asked, and stays (its words are the member's last answer).
 */
type Asked = { at: { x: number; y: number } | null; framed: boolean; quiet: boolean; barShown: boolean };
type State =
  | { kind: "idle" }
  | { kind: "armed"; place: string }
  | { kind: "pending"; place: string; asked: Asked }
  | { kind: "shown"; place: string; answer: IdenticalSymbolsResponse; current: number; framed: boolean; serial: number;
      /** The member moved to another copy: the position is announced, not the sentence again. */
      visited?: boolean }
  | { kind: "framing"; place: string }
  | { kind: "failed"; place: string; message: string };
const IDLE: State = { kind: "idle" };

type HandMeasures = ReturnType<typeof useHandMeasures>;

/**
 * Whether another tool of the plan takes its presses or the bottom of the plan: a count mark being placed or moved, a
 * search's rectangle, a search by example running or saying what failed, a hand measure's tool (its taps lay points,
 * select strokes or point a scale: none of them asks for a symbol).
 */
export function anotherPlanToolActive(marks: ReturnType<typeof useCountMarks>, search: ReturnType<typeof useCountSymbolSearch>,
  hand: HandMeasures = null) {
  return anotherPlanToolHolds(marks, search, hand) || Boolean(search?.error) || Boolean(hand?.tool);
}

/**
 * What the member's press cannot take over: a mark being placed or moved, a rectangle, a search running, a hand measure
 * with points laid or being saved. A search's leftover error is not one of them, nor a hand tool with nothing begun: the
 * tool (or S) clears the first, puts the second down, and arms.
 */
function anotherPlanToolHolds(marks: ReturnType<typeof useCountMarks>, search: ReturnType<typeof useCountSymbolSearch>,
  hand: HandMeasures = null) {
  return Boolean((marks?.mode.kind !== undefined && marks.mode.kind !== "idle") || search?.selecting || search?.busy
    || (hand?.tool && (hand.laid > 0 || hand.busy)));
}

/**
 * The screen around the plan: its workspace, or the pane whose header holds the tool (the Atelier's source PDF). Its key,
 * Escape and the focus given back all read the same root.
 */
function screenRoot(overlay: HTMLElement) {
  return overlay.closest<HTMLElement>("[data-workspace]") ?? overlay.closest<HTMLElement>("section") ?? overlay.parentElement;
}

/** Inside a control that keeps its Escape (a menu, a list, a popup open): the tool leaves it to them. */
const KEEPS_ESCAPE = "[role='menu'], [role='menubar'], [role='listbox'], [role='combobox'], [role='tree'], [aria-expanded='true'], [data-open]";

const EDGE_ICONS = { top: ArrowUp, right: ArrowRight, bottom: ArrowDown, left: ArrowLeft } as const;

export function IdenticalSymbolsLayer({ frame, projectId }: { frame: ItemDetailPageFrame; projectId: string }) {
  const shownDisplay = useIdenticalSymbolsDisplay();
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const hand = useHandMeasures();
  const shapes = usePlanShapes();
  // The shape tool too: its presses pose shapes, none asks for a symbol.
  const leaveSelection = frame.leaveSelection;
  const otherTool = Boolean(leaveSelection) || anotherPlanToolActive(marks, search, hand) || Boolean(shapes?.tool || shapes?.erasing);
  const held = anotherPlanToolHolds(marks, search, hand);
  const { attested, page, listenTaps, bring } = frame;
  const place = attested ? `${attested.jobId}:${attested.planFileId}:${page}` : null;
  const [stored, setState] = useState<State>(IDLE);
  // What belongs to another page or plan, or meets another tool, is closed.
  const state = stored.kind !== "idle" && stored.place === place && !otherTool ? stored : IDLE;
  // Closed for good: coming back to the page, or the tool put down, does not show it again.
  if (stored.kind !== "idle" && state.kind === "idle") setState(IDLE);
  const sent = useRef<AbortController | null>(null);
  const serial = useRef(0);
  const latest = useRef({ state, place, otherTool, held, search, hand, shapes, attested, page });
  useLayoutEffect(() => { latest.current = { state, place, otherTool, held, search, hand, shapes, attested, page }; });
  const path = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/count-marks/identical-symbols`;

  // Armed from the toolbar or its key, the tool waits for the next symbol once copies are cleared; engaged by a tap on
  // the plan, it leaves with them. Whatever closes it (another page, plan or tool) disarms it.
  const armed = useRef(false);
  useEffect(() => { if (state.kind === "idle") armed.current = false; }, [state.kind]);
  // While the tool is in use, a tap on a symbol under a shape's outline goes to the symbol: the shapes take no pointer.
  const yieldShapes = shapes?.setYielding;
  useEffect(() => {
    if (!yieldShapes) return;
    yieldShapes(state.kind !== "idle");
    return () => yieldShapes(false);
  }, [state.kind, yieldShapes]);
  /** Leaves the tool: nothing shown, the toolbar's button released. */
  const close = useCallback(() => {
    sent.current?.abort();
    sent.current = null;
    armed.current = false;
    setState(IDLE);
  }, []);
  /** Clears what is shown: back to waiting for a symbol if the tool was armed, else leaves. */
  const settle = useCallback(() => {
    const { place: at } = latest.current;
    setState(armed.current && at ? { kind: "armed", place: at } : IDLE);
  }, []);
  const arm = useCallback(() => {
    const { place: at, held: taken, otherTool: other, search: searching, hand: measuring, shapes: shaping } = latest.current;
    if (!at || taken) return;
    // A search's leftover error gives way: it said what failed, the member now asks for another tool. So does a hand
    // measure's tool with nothing begun: one tool on the plan at a time.
    leaveSelection?.();
    if (other && searching?.error) searching.dismissError();
    if (measuring?.tool) measuring.setTool(null);
    if (shaping?.tool) shaping.setTool(false);
    if (shaping?.erasing) shaping.setErasing(false);
    armed.current = true;
    setState({ kind: "armed", place: at });
  }, [leaveSelection]);
  /**
   * The toolbar's button or its key: arms the tool, or leaves it. A silent tap still running (the bar not shown) is not
   * the tool engaged: the press arms it, the tap goes on and the bar says it searches.
   */
  const toggle = useCallback(() => {
    const { state: now } = latest.current;
    if (now.kind === "pending" && !now.asked.barShown) {
      armed.current = true;
      setState({ ...now, asked: { ...now.asked, barShown: true } });
    } else if (now.kind === "idle") arm();
    else close();
  }, [arm, close]);
  // A request left behind (another page, another plan, a tool taken, the layer gone) is dropped.
  useEffect(() => { if (state.kind !== "pending") { sent.current?.abort(); sent.current = null; } }, [state.kind]);
  useEffect(() => () => sent.current?.abort(), []);

  const ask = useCallback(async (where: Pick<IdenticalSymbolsRequest, "at" | "box">, asked: Asked) => {
    const { place: at, attested: plan, page: shown } = latest.current;
    if (!at || !plan) return;
    sent.current?.abort();
    const controller = new AbortController();
    sent.current = controller;
    setState({ kind: "pending", place: at, asked });
    try {
      const answer = await callTakeoffApi(path, { method: "POST", signal: controller.signal,
        body: JSON.stringify({ jobId: plan.jobId, planFileId: plan.planFileId, page: shown, tab: TAB, ...where }) },
      identicalSymbolsResponseSchema, identicalSymbolsLabels.failure(), REQUEST_TIMEOUT_MS);
      if (controller.signal.aborted) return;
      sent.current = null;
      // A tap beside the copies clears them: they come back only on another symbol.
      if (asked.quiet && !answer.occurrences.length) settle();
      else setState({ kind: "shown", place: at, answer, current: 0, framed: asked.framed, serial: ++serial.current });
    } catch (error) {
      if (controller.signal.aborted) return;
      sent.current = null;
      if (asked.quiet) settle();
      else setState({ kind: "failed", place: at, message: errorMessageOr(error, identicalSymbolsLabels.failure()) });
    }
  }, [path, settle]);

  const shownAnswer = state.kind === "shown" ? state : null;
  const shownCopies = shownAnswer ? identicalSymbolsShown(shownAnswer.answer) : null;
  const counted = shownCopies?.counted ?? [];
  const visited = shownCopies?.visited ?? [];
  /**
   * Makes a copy the current one (the counted, then the doubtful); from the bar or an edge, brings it into view, zoomed
   * in if it is small.
   */
  const visit = useCallback((index: number, move = true) => {
    const { state: now } = latest.current;
    if (now.kind !== "shown") return;
    const { visited: copies } = identicalSymbolsShown(now.answer);
    if (!copies.length) return;
    const next = (index + copies.length) % copies.length;
    setState({ ...now, current: next, visited: true });
    if (move) bring(copies[next].box, { keepCloser: true });
  }, [bring]);

  // The plan's taps, while it shows an attested copy and no other tool takes them.
  useEffect(() => {
    if (!attested) return;
    return listenTaps({
      idle: () => !latest.current.otherTool && latest.current.state.kind !== "framing",
      tap: ({ point, tolerance }: PlanTap) => {
        const { state: now } = latest.current;
        const onPage = point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
        const copies = now.kind === "shown" ? identicalSymbolsShown(now.answer).visited : [];
        if (copies.length) {
          const hit = identicalSymbolAt(copies, point, ON_A_COPY + tolerance / 2);
          if (hit >= 0) { visit(hit, false); return; }
        }
        if (!onPage) { if (copies.length) settle(); else if (now.kind !== "armed") close(); return; }
        // Only the armed tool says that nothing is there: a tap on an idle plan that finds nothing stays silent.
        const barShown = now.kind !== "idle" && !(now.kind === "pending" && !now.asked.barShown);
        // Zoomed far out, a dozen pixels are more of the page than the server reads around a point.
        void ask({ at: { ...point, tolerance: Math.min(tolerance, IDENTICAL_SYMBOLS_LIMITS.tolerance) } },
          { at: point, framed: false, quiet: !armed.current || copies.length > 0, barShown });
      },
    });
  }, [ask, attested, close, listenTaps, settle, visit]);

  // The bar is shown unless a silent tap runs (a tap on an idle plan, which only shows copies if it finds some).
  const barMounted = state.kind !== "idle" && !(state.kind === "pending" && !state.asked.barShown);
  // The toolbar learns whether the tool runs here and whether it is engaged (its bar shown: the search card folds, the
  // button is pressed, the pointer aims); its presses arm or leave the tool.
  const { report, toggles } = frame.symbols;
  const engaged = barMounted;
  useEffect(() => { report({ available: Boolean(attested), engaged }); }, [attested, engaged, report]);
  useEffect(() => () => report({ available: false, engaged: false }), [report]);
  const seenToggles = useRef(toggles);
  useEffect(() => {
    if (seenToggles.current === toggles) return;
    seenToggles.current = toggles;
    toggle();
  }, [toggle, toggles]);
  // Its key, as the plan screens' other bare keys: never from a field, a dialog, or a control that takes letters.
  const overlay = frame.overlay;
  useEffect(() => {
    if (!attested || !overlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toUpperCase() !== SYMBOL_TOOL_KEY || event.repeat) return;
      if (!bareKeyMayDecide(event, screenRoot(overlay))) return;
      event.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [attested, overlay, toggle]);

  // Esc leaves the tool, before the screen's own Escape reads it, as the plan screens' bare keys decide (never from a
  // field or a dialog), and never from a control that keeps its Escape. The rectangle keeps its own.
  const open = state.kind !== "idle" && state.kind !== "framing";
  useEffect(() => {
    if (!open || !overlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(KEEPS_ESCAPE) || !bareKeyMayDecide(event, screenRoot(overlay))) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close, open, overlay]);

  // When the bar or the rectangle leaves with the focus, it comes back to the tool's button, or else to the plan.
  const slot = frame.symbols.barSlot;
  const rectangleMounted = state.kind === "framing";
  const mounted = useRef({ bar: false, rectangle: false });
  useLayoutEffect(() => {
    const was = mounted.current;
    mounted.current = { bar: barMounted, rectangle: rectangleMounted };
    const lost = (was.bar && !barMounted) || (was.rectangle && !rectangleMounted);
    if (!lost || !overlay || (document.activeElement && document.activeElement !== document.body)) return;
    const toolButton = screenRoot(overlay)?.querySelector<HTMLElement>(`button[aria-keyshortcuts="${SYMBOL_TOOL_KEY}"]`);
    (toolButton ?? overlay.parentElement)?.focus({ preventScroll: true });
  }, [barMounted, overlay, rectangleMounted]);

  // One live region, kept mounted while the plan can be asked: the bar comes and goes, what it says is read.
  const announced = (text: string) => overlay ? createPortal(<p role="status" aria-live="polite" className="sr-only"
    data-testid="symboles-identiques-annonce">{text}</p>, overlay) : null;
  // The live region first, at the same place whatever is shown, so it is never mounted again.
  if (!attested || state.kind === "idle") return <>{announced("")}</>;
  // What the frame shows of the page, in its pixels; what the panels leave free of it, normalised, for the edge markers.
  const { page: { width, height }, visible, around } = highlightedPage(frame);
  const free = frame.free;
  const region = { x0: (free.x - frame.offset.x) / width, y0: (free.y - frame.offset.y) / height,
    x1: (free.x + free.width - frame.offset.x) / width, y1: (free.y + free.height - frame.offset.y) / height };
  const view = shownAnswer ? identicalSymbolsShown(shownAnswer.answer) : null;
  const notice = shownAnswer ? identicalSymbolsNotice(shownAnswer.answer, shownAnswer.framed) : null;
  const canRefine = shownAnswer && !shownAnswer.framed &&
    (shownAnswer.answer.status === "raster" || (counted.length === 1 && !!shownCopies?.doubtful.length));
  const offscreen = view && !notice ? identicalSymbolsOffscreen(view.counted, region) : [];
  const startFraming = () => setState({ kind: "framing", place: place! });

  const status = state.kind === "pending" ? (state.asked.barShown ? identicalSymbolsWaiting.searching() : "")
    : state.kind === "armed" ? identicalSymbolsWaiting.armed()
      : state.kind === "framing" ? identicalSymbolsWaiting.framing()
        : state.kind === "failed" ? state.message
          : notice ? notice.text : identicalSymbolsSentence(shownAnswer!.answer);
  const doubtVisited = shownAnswer && shownCopies ? shownCopies.doubtful[shownAnswer.current - counted.length] : undefined;
  const announcement = !shownAnswer?.visited || !visited.length ? status
    : doubtVisited?.doubts ? identicalSymbolsDoubtPosition(shownAnswer.current - counted.length + 1, shownCopies!.doubtful.length, doubtVisited.doubts)
      : identicalSymbolsPosition(shownAnswer.current + 1, counted.length);
  const bar = (
    <WorkspaceCanvasBar label={identicalSymbolsLabels.tool()} status={status} area={slot ? undefined : free} announce={false}>
      {shownAnswer && !notice && visited.length > 1 ? <>
        <WorkspaceCanvasBarButton label={identicalSymbolsLabels.previous()} onClick={() => visit(shownAnswer.current - 1)}>
          <ChevronLeft className="size-4" aria-hidden="true" />
        </WorkspaceCanvasBarButton>
        <WorkspaceToolbarText>{`${shownAnswer.current + 1} / ${visited.length}`}</WorkspaceToolbarText>
        <WorkspaceCanvasBarButton label={identicalSymbolsLabels.next()} onClick={() => visit(shownAnswer.current + 1)}>
          <ChevronRight className="size-4" aria-hidden="true" />
        </WorkspaceCanvasBarButton>
      </> : null}
      {/* How the copies stand out, beside them: changed live, kept on this device. */}
      {shownAnswer && !notice ? <IdenticalSymbolsDisplayPicker {...shownDisplay} /> : null}
      {/* The keyboard's way too: from the armed tool, the rectangle takes the arrows and Enter. */}
      {canRefine || notice?.frame || state.kind === "failed" || state.kind === "armed"
        ? <WorkspaceCanvasBarButton onClick={startFraming}>Encadrer le symbole</WorkspaceCanvasBarButton> : null}
      {state.kind === "framing" ? <WorkspaceCanvasBarButton onClick={close}>Annuler</WorkspaceCanvasBarButton>
        : <WorkspaceCanvasBarButton label={identicalSymbolsLabels.close()} onClick={close}><X className="size-4" aria-hidden="true" /></WorkspaceCanvasBarButton>}
    </WorkspaceCanvasBar>
  );
  const edges = offscreen.map(({ edge, count, nearest }) => {
    const Icon = EDGE_ICONS[edge];
    const x = edge === "left" ? free.x + 28 : edge === "right" ? free.x + free.width - 28 : free.x + free.width / 2;
    // Below, above the bar when it floats over the plan.
    const y = edge === "top" ? free.y + 28 : edge === "bottom" ? free.y + free.height - (slot ? 28 : 80) : free.y + free.height / 2;
    return (
      <Button key={edge} variant="outline" size="sm" className={styles.edge} style={{ position: "absolute", left: x, top: y }}
        aria-label={identicalSymbolsEdgeLabel(edge, count)}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); visit(nearest); }}>
        <Icon className="size-3.5" aria-hidden="true" />{count}
      </Button>
    );
  });

  return (
    <>
      {announced(announcement)}
      {state.kind === "pending" && state.asked.at ? <span aria-hidden="true" data-testid="symboles-identiques-attente"
        className={styles.pulse} style={{ left: `${state.asked.at.x * 100}%`, top: `${state.asked.at.y * 100}%`,
          ["--identical-symbols-color" as string]: IDENTICAL_SYMBOLS_COLOR_TOKENS[shownDisplay.display.color] }} /> : null}
      {shownAnswer && view && view.visited.length + view.legend.length > 0 ? <IdenticalSymbolsHighlight counted={view.counted}
        legend={view.legend} doubtful={view.doubtful} current={shownAnswer.current} page={{ width, height }} visible={visible}
        around={around} appearKey={String(shownAnswer.serial)} display={shownDisplay.display} /> : null}
      {state.kind === "framing" ? <PlanRectangle frame={frame} label={identicalSymbolsLabels.rectangle()} testId="symboles-identiques-rectangle"
        onCancel={close} onAdd={(box) => {
          const side = Math.max(box.x1 - box.x0, box.y1 - box.y0);
          if (Math.min(box.x1 - box.x0, box.y1 - box.y0) < MIN_BOX || side > IDENTICAL_SYMBOLS_LIMITS.box) {
            setState({ kind: "failed", place: place!, message: identicalSymbolsLabels.frameCloser() });
          } else void ask({ box }, { at: null, framed: true, quiet: false, barShown: true });
        }} /> : null}
      {overlay ? createPortal(edges, overlay) : null}
      {/* A bar with nothing to say is not shown: an empty paper strip over the plan read as a broken tool. */}
      {!barMounted || !status ? null : slot ? createPortal(bar, slot) : overlay ? createPortal(bar, overlay) : null}
    </>
  );
}
