"use client";

import { createContext, useContext } from "react";

import type { PlanTraceShown } from "@/components/plan-traces/PlanTracesLayer";
import type { ReadShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
import type { ReadShownPageStrokes } from "@/components/plan-traces/readShownPageStrokes";
import type { WorkspacePanelState } from "@/components/workspace";
import type { PlanTracesPageView, PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { RatioHandScale } from "@/lib/takeoff/plan-traces/scale";
import type { DrawnSnapKind } from "@/lib/takeoff/plan-traces/drawn-snap";
import type { DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import type { HandFillTaken, HandGesture, HandMeasure, HandMeasurePointer, HandScaleOffer, HandScaleView, HandStrokesRefusal }
  from "@/lib/takeoff/plan-traces/hand-measures";

import type { FollowShown } from "./useHandFollow";
import type { HandOverlapShown } from "./useHandOverlap";
import type { PlanTraceSum, PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import type { SharedBandExclusion } from "@/lib/takeoff/shared-bands/bands";
import type { PdfPageGeometry } from "@/components/takeoff/review/usePdfPage";
import type { TracePicked } from "@/lib/takeoff/plan-traces/trace-pick";
import type { usePrintedHandScales } from "./usePrintedHandScales";

/**
 * What the hand measures' scope (HandMeasuresScope) shares with its layer on the plan, its tools and its panel.
 */

/** The poste shown and the exact copy of its plan: only a copy a reading sealed carries tracés. */
export type HandMeasuresTarget = {
  itemId: string;
  /**
   * The poste's expected unit: a metric length or the square metre (its measure is read from it, handMeasureOf). Any
   * other unit mounts the scope for « Tracer puis choisir » alone (`pickOnly`): the poste's own tools are not offered.
   */
  unit: string;
  plan: { logicalId: string; planFileId: string; generation: string | null; contentSha256: string };
};

/**
 * What « retenir » opens the existing entry with: the total in the poste's unit (two decimals, French), that unit and the
 * note the tool writes; the screen adds this plan as the scope and « Calcul documenté » as what it rests on. All stays
 * the member's to change or cancel; nothing is sent before the entry's own confirmation.
 */
export type HandMeasurePrefill = {
  quantity: string; unit: string; note: string;
  /** What the entry says its quantity is, when not the hand tracés' total (« Retenir cette longueur »: a vector length). */
  origin?: string;
};

/** Whether the entry gesture is offered for the poste on this plan, and the entry it already carries there. */
export type HandMeasuresRetain = {
  /** The sentence that says why the tracés cannot be retained here; null when they can. */
  refusal: string | null;
  /** The poste's entry on this plan, when there is one. */
  entry: { quantity: number; unit: string } | null;
  /** The poste has an entry for the whole affaire, which keeps its priority. */
  affaireEntry: boolean;
  onRetain: (prefill: HandMeasurePrefill) => void;
};

/**
 * « trace »: lay the points of a length or of a surface's outline; « follow »: take a printed run (lengths only);
 * « fill »: take the zone the drawing closes round a tap (surfaces only); « scale »: point the two ends of a printed
 * dimension; « pick » (« Tracer puis choisir »): lay a length or an outline for no poste yet, chosen once finished. The
 * first three measure the poste shown (HandGesture): which of them a poste has comes from its measure
 * (HAND_MEASURE_GESTURES).
 */
export type HandTool = HandGesture | "scale" | "pick";

/** What attaching the stroke picked to a poste did: written (the tracés read again), or why not, the stroke kept. */
export type TracePickAttach = { ok: true; view: PlanTracesView | null } | { ok: false; message: string };

/**
 * « Tracer puis choisir »: the stroke laid with the tools of « Tracer » for no poste, finished into `picked` for the
 * member to choose; nothing is written before `attach`.
 */
export type HandPick = {
  /** Why the tool may not be used on the plan shown (the plan sent, a role that reads, a page not drawn); null when it may. */
  unavailable: string | null;
  /** What the stroke measures: the member's choice, else the poste's measure, else a length. */
  measure: HandMeasure;
  setMeasure: (measure: HandMeasure) => void;
  /** The stroke finished, waiting for the choice; null while drawing or without a stroke. */
  picked: TracePicked | null;
  /** Lays the stroke picked as a tracé of the poste named (any poste of the list), then reads the tracés again. */
  preparePipe: () => void;
  pipeValue: (points: PlanTracePoint[]) => PlanTraceValue | null;
  stagePipe: (points: PlanTracePoint[], pipe: NonNullable<TracePicked["pipe"]>) => boolean;
  attach: (itemId: string) => Promise<TracePickAttach>;
  /** Let go of the stroke picked without writing anything; « Rétablir » brings it back for a few seconds. */
  erase: () => void;
  erased: boolean;
  restore: () => void;
  /** The copy's tracés read again (an entry refused because they changed): the view read, or null when it failed. */
  reread: () => Promise<PlanTracesView | null>;
};

/**
 * The page the plan shows, as the layer reports it: only what a pan or a zoom leaves as it is; the functions read the view
 * as it is drawn when they are called.
 */
export type HandMeasuresFrame = {
  page: number;
  size: PlanPageSize;
  geometry: PdfPageGeometry | null;
  /** Screen pixels per page point, now. */
  scale: () => number;
  centre: (point: PlanTracePoint) => void;
  /** The part of the page the frame shows now, normalised; null when none. */
  visible: () => { x0: number; y0: number; x1: number; y1: number } | null;
  drawnStrokes?: ReadShownPageStrokes;
  /** Reads the printed labels of the page (« Postes compatibles »). */
  printedLabels?: ReadShownPageLabels;
};

export type HandStrokes =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "read"; index: DrawnSelectionIndex }
  | { status: "refused"; sentence: string; reason: HandStrokesRefusal; retry?: boolean };

/** « Remplir une zone »: the zone found round a tap, shown on the plan, not saved before « Enregistrer la zone ». */
export type FillShown = { points: PlanTracePoint[] };

export type HandNotice = {
  text: string;
  tone: "neutral" | "success" | "warning" | "danger";
  /** « Tracer une surface » offered instead: a zone the drawing does not close is traced by hand. */
  manual?: boolean;
  /** « Annuler » the runs just added (removes them). */
  undo?: string[];
  /** Confirmed removals before this remaining part of the take. */
  undoRemoved?: number;
  /** « Rétablir » a tracé just removed (lays it again, of the kind it was). */
  restore?: { kind: HandMeasure; origin: "hand" | "drawing"; points: PlanTracePoint[] };
  /** « Réessayer » the command that met a network failure, with the same intention key. */
  retry?: boolean;
  /** Said of the stroke in progress as it stood: let go once a point is laid or taken back. */
  stroke?: boolean;
  /** Said of a tracé or a take saved without a value: the page's scale is offered beside it (HandScaleChoice). */
  scale?: boolean;
  scaleTraceIds?: string[];
};

export type HandMeasuresStatus = "loading" | "ready" | "error" | "refused";

/**
 * A tracé of the poste as the layer and the panel show it: « hand » laid freehand, « drawing » taken on a printed run;
 * `counted` unless it is of the other measure than the poste's (a length on a poste in m²), which no total adds.
 */
export type HandTraceShown = PlanTraceShown & { origin: "hand" | "drawing"; counted: boolean };

export type HandMeasuresContextValue = {
  status: HandMeasuresStatus;
  /** The poste shown is in a unit the hand measures do not serve: only « Tracer puis choisir » is offered. */
  pickOnly: boolean;
  pick: HandPick;
  itemId: string;
  unit: string;
  /** What the poste's tracés measure, read once from its unit: lengths or surfaces. */
  measure: HandMeasure;
  /** The gestures that measure it, in the order the tools show them. */
  gestures: readonly HandGesture[];
  page: number;
  view: PlanTracesView | null;
  pageView: PlanTracesPageView | null;
  /** The poste's tracés of this page, of either measure, in the order laid, each with its value and author (not the viewer). */
  traces: HandTraceShown[];
  frame: HandMeasuresFrame | null;
  setFrame: (frame: HandMeasuresFrame | null) => void;
  canEdit: boolean;
  /** Why the member may only read: the sentence, or null. */
  readOnly: string | null;
  frozen: boolean;
  /** The page shown is not the one the tracés were laid on, or its geometry is unknown: they are consulted only. */
  pointingBlocked: string | null;
  tool: HandTool | null;
  setTool: (tool: HandTool | null, leavingFor?: "annotations") => void;
  /** Unfinished vertices suspended by « Annoter », scoped like the live draft. */
  pausedTrace: "trace" | "pick" | null;
  /** Only the vertices laid. The moving tip belongs to the layer and its card (useHandTip). */
  draft: readonly PlanTracePoint[];
  /** The vertices laid so far (the hovering tip is not one). */
  laid: number;
  /** « Suivre un trait » : what is selected before it is taken, and how to change it. */
  follow: {
    shown: FollowShown | null;
    note?: string | null;
    value: PlanTraceValue | null;
    /** The tool's last tap, normalised, whatever it found (a printed label where no stroke is), while the tool is on. */
    tappedAt: PlanTracePoint | null;
    /** What the page can still hold at most, in tracés and points; null before the page is read. */
    room: { traces: number; points: number } | null;
    take: () => void;
    nextCandidate: () => void;
    toggleAxis: () => void;
    nextPath: () => void;
    sameStyle: () => void;
    inspect: (points: PlanTracePoint[]) => void;
    measure: (points: PlanTracePoint[]) => PlanTraceValue | null;
    back: () => void;
    clear: () => void;
  };
  /**
   * « Remplir une zone » (a poste in m²): the zone found round the last tap, shown before it is saved, with its value;
   * `taken`, why the poste already measures it on this page (handFillTaken: never saved twice), or null; `refusal`, why
   * the tool is not offered on this page (its strokes cannot be read), or null.
   */
  fill: {
    shown: FillShown | null;
    value: PlanTraceValue | null;
    taken: HandFillTaken | null;
    refusal: string | null;
    confirm: () => void;
    clear: () => void;
  };
  /**
   * What is about to be kept overlaps a tracé already kept on this page (any poste): the warning, the common part shown on
   * the plan, and the member's choices; null otherwise (useHandOverlap).
   */
  overlap: HandOverlapShown | null;
  /** A tool asked on a page without a usable scale: the scale is posed first, unless the member declines. */
  scaleFirst: HandTool | null;
  declineScale: () => void;
  /** The keyboard's pointer on the plan, once a key moved it. */
  pointer: PlanTracePoint | null;
  movePointer: (point: PlanTracePoint) => void;
  /** A tap or a key at a point: lays a vertex, takes the run, or points a dimension's end, as the tool does. */
  act: (point: PlanTracePoint | null, pointer: HandMeasurePointer) => void;
  finish: () => void;
  undoVertex: () => void;
  /** Escape: the stroke in progress first, then the tool. */
  escape: () => void;
  cancelStroke: () => void;
  snap: boolean;
  setSnap: (snap: boolean) => void;
  strokes: HandStrokes;
  /** Reads again a page whose strokes could not be read. */
  retryStrokes: () => void;
  scaleOffer: HandScaleOffer | null;
  scaleUnavailable: boolean;
  scaleBasis: { size: PlanPageSize; scale: PlanTracesPageView["scale"]; printed: ReturnType<typeof usePrintedHandScales> } | null;
  /** The two ends of the dimension pointed, while the scale is posed. */
  scaleDraft: { page: number; from: PlanTracePoint | null; to: PlanTracePoint | null; view?: HandScaleView };
  poseScale: (view?: HandScaleView) => void;
  /** A poste with a live tracé on this page was sent: its hand scale is neither posed, replaced nor cleared. */
  scaleFrozen: boolean;
  setScale: (length: number, unit: "m" | "cm" | "mm") => Promise<string | null>;
  clearScale: () => void;
  cancelScale: () => void;
  /**
   * The title block's ratio, offered as the page's scale in one gesture, where the page has no usable scale, a scale may
   * be posed there, and the member may pose it; empty otherwise. The automatic reading's (cartoucheHandScale), or, on a
   * page without one, those its printed text names (usePrintedHandScales): several are listed, none chosen.
   */
  cartoucheScales: readonly RatioHandScale[];
  /** Poses a ratio offered as the page's hand scale, through the same command as a dimension pointed. */
  applyCartoucheScale: (offered: RatioHandScale, typed?: boolean) => void;
  /**
   * A stroke card is mounted (it registers itself through hostScaleEntry): the real length of the dimension pointed is
   * typed there, where the member works, and the page's scale it offers (cardOffersScale) is not offered again in the
   * panel; without one, the panel's own form and offer serve.
   */
  scaleEntryInCard: boolean;
  hostScaleEntry: () => () => void;
  /** The sum of the poste's tracés of its measure on this plan, less what the shared bands of its sheets leave out. */
  total: PlanTraceSum | null;
  /** What the shared bands left out of that sum (« 12,40 m exclus : bande commune comptée sur Z1 »), or null. */
  excluded: SharedBandExclusion | null;
  /** The pages of this plan that carry a tracé of the poste's measure. */
  measuredPages: number[];
  /** The poste's tracés of the other measure on this plan: shown, never counted. */
  offMeasure: number;
  otherPages: Array<{ page: number; count: number }>;
  showPage: (page: number) => void;
  selectedId: string | null;
  select: (id: string | null) => void;
  remove: (id: string) => void;
  /** Asks to remove a tracé (the confirmation, from the panel or the plan). */
  askRemove: (id: string) => void;
  /** Lays again what was just removed, or removes what was just added. */
  undoNotice: () => void;
  notice: HandNotice | null;
  /** Says a word on the card (and to assistive tech): what a gesture did not do, and why. */
  inform: (text: string) => void;
  dismissNotice: () => void;
  retry: () => void;
  readAgain: () => void;
  busy: boolean;
  /**
   * A command of this screen is under way, or the tracés are being read again after it (a take's own read included):
   * the total may be about to change, so it is not offered to be retained meanwhile.
   */
  settling: boolean;
  announcement: string;
  panel: WorkspacePanelState;
  retain: HandMeasuresRetain | null;
};

/** Only these readers follow every move of the pen. The poste, its tools and the table follow points laid. */
export type HandTip = {
  draft: readonly PlanTracePoint[];
  draftValue: PlanTraceValue | null;
  /** The run under a hovering mouse or pen, before the tap. */
  preview: { points: PlanTracePoint[]; value: PlanTraceValue | null } | null;
  /** What the tip is caught on (the snap's kind), for its marker and its word: an end, a junction, a turn, the stroke. */
  caught: { point: PlanTracePoint; kind: DrawnSnapKind } | null;
};

export const HandTipContext = createContext<HandTip & {
  /** Where the tip is above the plan, and what it is (a mouse unless said): its reach on a point laid is its own. */
  hover: (point: PlanTracePoint | null, pointer?: HandMeasurePointer) => void;
}>({ draft: [], draftValue: null, preview: null, caught: null, hover: () => undefined });

export function useHandTip() {
  return useContext(HandTipContext);
}

export const HandMeasuresContext = createContext<HandMeasuresContextValue | null>(null);

/** The hand measures of the poste shown, or null where the screen offers none (a unit they do not serve, no sealed copy…). */
export function useHandMeasures() {
  const hand = useContext(HandMeasuresContext);
  return hand?.pickOnly ? null : hand;
}

/**
 * The scope whatever the poste's unit: what the layer, the toolbar, the stroke card and the window of « Tracer puis
 * choisir » read. A poste in a unit not served gives `pickOnly`, its own measures empty.
 */
export function useHandMeasuresScope() {
  return useContext(HandMeasuresContext);
}

/** The panel « Mesures à la main » the tool opens. */
export const HAND_MEASURES_PANEL_ID = "poste-detail-mesures-main";
