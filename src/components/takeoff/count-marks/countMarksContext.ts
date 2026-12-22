"use client";

import { createContext, useContext } from "react";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { WorkspacePanelState } from "@/components/workspace";
import type { Completion, CompletionTarget } from "@/components/takeoff/item-detail/useCompletions";
import type {
  TakeoffCountMark,
  TakeoffCountMarkGesture,
  TakeoffCountMarkRemovalReason,
  TakeoffCountMarkSummary,
} from "@/lib/takeoff/count-marks";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";
import type { Loaded } from "@/components/takeoff/count-marks/countMarksReads";
import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import type {
  CountMarkDraft,
  CountMarkObjectAnswer,
  CountMarkPageSize,
  CountMarkPoint,
  CountMarkShown,
  CountRegion,
} from "@/lib/takeoff/count-marks-view";
import type { PdfPageGeometry } from "@/components/takeoff/review/usePdfPage";

/**
 * What the counted marks' scope (CountMarksScope) shares: the types of its context, the context the layer, the list, the
 * tools and the history read through useCountMarks, and the values the scope's hooks use with it.
 */

/** The panel « Repères du poste » opens: the list, the count and the history of the item's marks. */
export const COUNT_MARKS_PANEL_ID = "poste-detail-reperes";

/** The states a member still decides on a page before declaring it verified. */
export const UNDECIDED_STATES: readonly string[] = ["proposed", "to_attribute"];

export type CountMarksAnswer = {
  answerId: string;
  jobId: string;
  /** The pages the answer's reading covered (searched and unreadable): the only pages it has marks on. */
  scopePages: readonly number[];
};

export type CountMarksTarget = { answerId: string; itemId: string; label: string;
  /** The pages the destination's answer read: a mark goes to it only from one of them (the command checks it). */
  scopePages: number[] };

/**
 * What the plan shows of the page: its size at scale 1 and its geometry, and how to bring a point to the centre. Only what
 * a pan or a zoom leaves as it is: the functions read the view as it is when they are called.
 */
export type CountMarksPlanFrame = {
  page: number;
  size: CountMarkPageSize;
  geometry: PdfPageGeometry | null;
  centre: (point: CountMarkPoint) => void;
  /** Brings a box of the page into view at the shared rule's scale (plan-bring.ts); absent where the plan cannot zoom. */
  bring?: ItemDetailPageFrame["bring"];
  /** The part of the page the frame shows now, normalised: where a mark placed by the keyboard starts; null when none is. */
  visible: () => CountRegion | null;
  /** The part of the page seen between the panels laid over the plan, as `visible`. */
  clear: () => CountRegion | null;
  /** When the member last moved the view, or it was brought where they asked (ItemDetailPageFrame). */
  movedAt: () => number;
  /**
   * Where the page is laid: the frame's size, the part the panels leave free, the page shown and its size. It changes when
   * the frame is resized or a panel moves, never with a pan or a zoom (the guided review centres its candidate again).
   */
  placement: string;
  /** Whether the sheet of this page is drawn (its render completed): a page is verified on its sheet only. */
  painted: boolean;
  drawing?: ItemDetailPageFrame["drawing"];
  /** Whether the member fitted the page (« Ajuster ») and has not moved it since: the view as it is now, as `visible`. */
  fittedByUser: () => boolean;
};

export type CountMarksMode =
  | { kind: "idle" }
  | { kind: "add"; point: CountMarkPoint }
  | { kind: "move"; markId: string; point: CountMarkPoint };

/** The member's word asked before a gesture is put in the session: never decided by the screen. */
export type CountMarksQuestion = {
  kind: "add" | "move" | "retain" | "restore";
  /** The mark the gesture is on; null for an add. */
  mark: CountMarkShown | null;
  point: CountMarkPoint;
  neighbours: CountMarkShown[];
};

/**
 * A gesture of the session the database refused beside retained marks it named (a possible duplicate): the member says,
 * about each, whether it is the same object or a distinct one. twins: marks the database knows; additions: marks added in
 * the session (by their key).
 */
export type CountMarksRefusedQuestion = { entryId: string; op: TakeoffCountMarkGesture["op"]; twins: string[]; additions: string[];
  /** The answer the twins are retained for: the shown one, or a reattribution's target (its marks are read for them). */
  answerId: string;
  /** The refused gesture's page: the twins are on it. */
  page: number };

/** A retained mark a refusal named, read for its question: where it is, on which page. */
export type CountMarkNeighbour = CountMarkPoint & { page: number };

export type CountMarksStatus = "none" | "outside" | "loading" | "ready" | "refused" | "error" | "changing" | "sent-changed";

/** The dialog a gesture opens, from the list or the plan: the reason of a removal, the item a mark is given to. */
export type CountMarksDialog = { kind: "remove" | "reattribute"; markId: string } | null;

export type Session = { viewerId: string; draft: CountMarkDraft };

/** The removed marks of the page, read at one revision (the page's). */
export type Removed = { marks: TakeoffCountMark[]; total: number; nextAfter: string | null; revision: number };
export const removedOf = (read: CountMarksView): Removed => ({ marks: read.marks, total: read.total, nextAfter: read.nextAfter,
  revision: read.revision });

/** Why several marks are removed at once; `duplicates`: those of them removed as the double of a retained mark. */
export type CountMarksRemoval = { reason: TakeoffCountMarkRemovalReason; note: string | null; duplicates?: ReadonlySet<string> };

/** The gestures a batch put in the session (their ids, to undo them together), or null when nothing was changed. */
export type CountMarksGestures = readonly string[] | null;

export type CountMarksContextValue = {
  status: CountMarksStatus;
  answer: CountMarksAnswer | null;
  page: number;
  loaded: Loaded | null;
  reloading: boolean;
  readFailed: boolean;
  shown: CountMarkShown[];
  removed: Removed | null;
  refusedQuestion: CountMarksRefusedQuestion | null;
  /** The retained marks a refusal named that the page shown does not hold (another page, a reattribution's target). */
  refusedNeighbours: Record<string, CountMarkNeighbour>;
  /** Brings a point of a page to the centre, that page's sheet shown first when it is another one. */
  centreOn: (page: number, point: CountMarkPoint) => void;
  answerRefused: (answer: { object: "same"; sameAs: string } | { object: "distinct" } | "cancel") => void;
  /** The gestures being sent: they are changed once the save ends. */
  inFlight: ReadonlySet<string>;
  loadMoreRemoved: () => void;
  retry: () => void;
  draft: CountMarkDraft | null;
  staleEntries: Set<string>;
  askWords: boolean;
  activeId: string | null;
  mode: CountMarksMode;
  question: CountMarksQuestion | null;
  notice: string;
  announcement: string;
  saving: boolean;
  canEdit: boolean;
  /** Why the marks cannot be pointed on this page drawing (other bytes than those recorded), or null. */
  pointingBlocked: string | null;
  planFrame: CountMarksPlanFrame | null;
  itemLabels: Record<string, string>;
  targets: CountMarksTarget[];
  historyVersion: number;
  pageSize: CountMarkPageSize | null;
  summary: TakeoffCountMarkSummary | null;
  reader: CountMarksReader;
  dialog: CountMarksDialog;
  panel: WorkspacePanelState; // The marks' panel's choice: every ask to open it ends a fold of the frame.
  openDialog: (kind: "remove" | "reattribute", markId?: string | null) => void;
  closeDialog: () => void;
  /** A refused read met elsewhere (the history): everything is withdrawn. Returns whether it was one. */
  refuse: (error: unknown) => boolean;
  setPlanFrame: (frame: CountMarksPlanFrame | null) => void;
  /** `inspect`: a mark chosen on the plan opens the marks' window and its « Preuve du repère » (proofAsked moves on). */
  select: (markId: string | null, options?: { centre?: boolean; announce?: boolean; inspect?: boolean }) => void;
  /** Moves on each time a mark is chosen to be inspected: the foot opens « Preuve du repère » then. */
  proofAsked: number;
  step: (step: -1 | 1 | "first" | "last") => void;
  startAdd: () => void;
  startMove: (markId?: string | null) => void;
  movePointer: (point: CountMarkPoint) => void;
  place: (point?: CountMarkPoint) => void;
  /**
   * Adds a mark at a point of the page shown, as « Ajouter un repère » places it (its word asked beside a retained mark), not
   * saved: a shape counted for the poste (plan-shapes). `expected` is the answer and the page the gesture was made for:
   * another one shown now adds nothing. Returns « added » (in the session), « asked » (its word asked beside a retained
   * mark, nothing added yet) or null (refused, its reason said).
   */
  addAt: (point: CountMarkPoint, expected?: { answerId: string; page: number }) => "added" | "asked" | null;
  cancelMode: () => void;
  answerQuestion: (word: CountMarkObjectAnswer | "cancel") => void;
  remove: (markId: string, reason: TakeoffCountMarkRemovalReason, note: string | null) => void;
  /**
   * Removes the marks in one batch (the legend's by default, a shared band's duplicates, a symbol search's doubtful
   * copies), or none when the draft would pass one save's limit or one of them cannot be.
   */
  removeLegendMarks: (markIds: readonly string[], removal?: CountMarksRemoval) => CountMarksGestures;
  /** Removes these marks of the page shown at once, each with the reason, as one change to save: removeLegendMarks. */
  removeMarks: (markIds: readonly string[], reason: "legend_or_detail" | "not_this_item") => CountMarksGestures;
  /**
   * Retains these proposals of the page shown at once, as one change to save; none when one of them holds a question the
   * member answers alone (countMarkZoneQuestions), or when the draft would pass one save's limit.
   */
  retainMarks: (markIds: readonly string[]) => CountMarksGestures;
  decide: (op: "retain" | "restore", markId?: string | null) => void;
  reattribute: (markId: string, target: CountMarksTarget) => Promise<void>;
  verifyPage: () => void;
  /**
   * How many marks of the page shown the session leaves to decide, as the command judges it (the server's facts of the
   * page, then the session's gestures); null when it cannot be told yet (lots of the page still unread).
   */
  pageLeft: number | null;
  withoutEntry: (id: string) => boolean;
  /** Undoes several gestures of the session at once, as one change (a zone kept or dismissed). */
  withoutEntries: (ids: readonly string[]) => boolean;
  giveDistinct: (id: string) => void;
  save: () => Promise<void>;
  discard: () => void;
  loadMore: () => void;
  showRemoved: (show: boolean) => void;
  dismissNotice: () => void;
  /** The screen's completions (the detail's rule): what started for this answer, and the screen it belongs to. */
  start: (target: CompletionTarget) => Completion;
  screen: string;
  /** Reads the screen again (a read of it met a later revision): the gestures kept, the member told. */
  readAgain: () => void;
};

export const CountMarksContext = createContext<CountMarksContextValue | null>(null);

export function useCountMarks() {
  return useContext(CountMarksContext);
}

export const newKey = () => crypto.randomUUID();

/** A change of the session shown, as the scope makes it (its updateDraft): returns whether it applied. */
export type UpdateCountMarkDraft = (change: (draft: CountMarkDraft) => CountMarkDraft,
  options?: { bySave?: boolean; discard?: boolean }) => boolean;
