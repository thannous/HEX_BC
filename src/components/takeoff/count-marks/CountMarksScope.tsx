"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { CountMarksDisplayProvider } from "@/components/takeoff/count-marks/CountMarkSign";
import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountZoneReviewProvider } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { useWorkspacePanelState } from "@/components/workspace";
import { isRightRefusal, useCompletions } from "@/components/takeoff/item-detail/useCompletions";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffCountMark, TakeoffCountMarkRemovalReason, TakeoffCountPageGeometry } from "@/lib/takeoff/count-marks";
import { createCountMarksReader, type CountMarksReader } from "@/lib/takeoff/count-marks-client";
import {
  ChangingMarksError,
  isChanging,
  readCountMarkLots,
  readSession,
  refusalSentence,
  storeSession,
  type Loaded,
} from "@/components/takeoff/count-marks/countMarksReads";
import {
  COUNT_MARKS_EDIT_LIMIT,
  countMarkDuplicateDetailSchema,
  countMarksEditRequestSchema,
  TAKEOFF_COUNT_MARKS_PLAN_SENT_MESSAGE,
  TAKEOFF_COUNT_MARKS_READ_CHANGING_MESSAGE,
} from "@/lib/takeoff/count-marks-contracts";
import {
  COUNT_MARK_SHOWN_STATE_LABELS,
  canRemoveRecordedCountMark,
  changesPendingCountMarkSave,
  countMarkBringBox,
  countMarksChange,
  countMarksChangeSentence,
  countPageGeometry,
  draftAdd,
  draftCommand,
  draftDecide,
  draftCommandEntries,
  draftMarkId,
  draftMove,
  draftReattribute,
  draftRemove,
  emptyCountMarkDraft,
  isDraftMarkId,
  retainedNeighbours,
  sameCountPage,
  shownCountMarks,
  staleDraftEntries,
  symbolSearchProposal,
  type CountMarkDraft,
  type CountMarkObjectAnswer,
  type CountMarkPageSize,
  type CountMarkPoint,
  type CountMarkShown,
} from "@/lib/takeoff/count-marks-view";
import { invalidViewDecision } from "@/lib/takeoff/count-view-link";
import { countMarkZoneQuestions } from "@/lib/takeoff/count-marks-zones";
import { plural } from "@/lib/text/plural";

import {
  COUNT_MARKS_PANEL_ID,
  CountMarksContext,
  newKey,
  removedOf,
  UNDECIDED_STATES,
  type CountMarkNeighbour,
  type CountMarksAnswer,
  type CountMarksContextValue,
  type CountMarksDialog,
  type CountMarksGestures,
  type CountMarksMode,
  type CountMarksPlanFrame,
  type CountMarksQuestion,
  type CountMarksRefusedQuestion,
  type CountMarksRemoval,
  type CountMarksStatus,
  type CountMarksTarget,
  type Removed,
  type Session,
} from "./countMarksContext";
import { IN_FLIGHT_NOTICE, NOTHING_IN_FRAME_NOTICE, SESSION_FULL_NOTICE, UNSAVED_REATTRIBUTION_NOTICE } from "./countMarksNotices";
import { useCountMarksPageVerification } from "./useCountMarksPageVerification";
import { useCountMarksRefusals } from "./useCountMarksRefusals";
import { useCountMarksRemoved } from "./useCountMarksRemoved";
import { useCountMarksSaveRecovery } from "./useCountMarksSaveRecovery";
import { useCountMarksSessionEntries } from "./useCountMarksSessionEntries";

/**
 * The counted marks of the answer the detail of an item shows (lot 5): one state for the layer on the plan, the
 * accessible list and the history, fed by the marks' readers and changed only by their edit command.
 *
 * - The marks of the page shown are read by lots of 1,000 (five lots at most without asking): the server's total is said
 *   apart from the number loaded. Removed marks are read on demand and never drawn.
 * - A correction session holds N gestures; it is kept for the tab by member and answer (a reload, another item, another
 *   page lose nothing) and saved in one command under the revision it was made on and one intention key.
 * - A stale revision reads the marks again, says what changed and keeps every gesture as typed, to be saved again.
 * - Any refused read (no session, no right, no affaire) withdraws the layer, the list and the history, as the table of
 *   items withdraws itself; a page outside the answer's scope is not read.
 * - Every read of the screen (the page's lots, its removed marks, the history, the count) is of one revision, or the
 *   screen reads again, the gestures kept and the member told.
 * - What ends later (a save, a read) is the detail's one rule (useCompletions): addressed to the answer, and for a read
 *   the page, that started it; it updates what it was for (that member's session on that answer) and touches what is
 *   shown only while it is still that, a failure as a success.
 */

export {
  useCountMarks,
  type CountMarkNeighbour,
  type CountMarksAnswer,
  type CountMarksContextValue,
  type CountMarksDialog,
  type CountMarksMode,
  type CountMarksPlanFrame,
  type CountMarksQuestion,
  type CountMarksRefusedQuestion,
  type CountMarksStatus,
  type CountMarksTarget,
} from "./countMarksContext";

/** The same labels for the same items, whatever the object that carries them. */
function sameLabels(left: Record<string, string>, right: Record<string, string>) {
  if (left === right) return true;
  const items = Object.keys(left);
  return items.length === Object.keys(right).length && items.every((itemId) => left[itemId] === right[itemId]);
}

/**
 * A mark (or a point) brought into view: its box (a symbol found) or a small box around it, zoomed by the shared rule
 * (plan-bring.ts); only centred where the plan cannot zoom.
 */
function bringMark(frame: CountMarksPlanFrame | null,
  mark: CountMarkPoint & { mark?: TakeoffCountMark | null; box?: readonly number[] | null }) {
  if (!frame) return;
  if (!frame.bring) {
    frame.centre(mark);
    return;
  }
  // A mark in sight and drawn large enough keeps the scale (centred and ringed): checking marks one after the other with
  // the list's keys never waits for the sheet to be drawn again.
  frame.bring(countMarkBringBox(mark, mark.mark, frame.size), { keepCloser: true, outline: true, zoomIfNeeded: true });
}

export function CountMarksScope({ projectId, answer, page, itemLabels: labelsGiven, reader: given, onSaved, readOnly = false, revisionVersion, sentRevision,
  onRefused, showPage, symbolSearchItemId, defaultPanelOpen = true, armAddFor = null, onArmed, children }: {
  projectId: string;
  answer: CountMarksAnswer | null;
  page: number;
  itemLabels: Record<string, string>;
  /** The readers to use; by default the affaire's routes. */
  reader?: CountMarksReader;
  revisionVersion?: string;
  /** Show the submitted mark positions only while the page is read at the receipt's revision. */
  sentRevision?: number;
  /**
   * Called once a save changed answers' marks, with every answer its command named (the one saved, maybe no longer the
   * one shown, and the others a move or a reattribution changed), and the item of each when the screen knows it: what
   * reads them (their items' decisions, their quantities) reads again.
   */
  onSaved?: (answers: Array<{ answerId: string; itemId: string | null }>) => void;
  /** Marks consulted only (an earlier reading's own): no gesture, whatever the server allows, drawn from the server alone. */
  readOnly?: boolean;
  /**
   * The screen that owns the marks (the detail), told of a refusal of the member's right met on any read or command of
   * the marks: it withdraws itself with them. Returns whether it was one.
   */
  onRefused?: (caught: unknown) => boolean;
  /** Shows another page of the plan (the question of a refusal names marks of the refused gesture's page). */
  showPage?: (page: number) => void;
  symbolSearchItemId?: string;
  /** Whether the marks' panel starts open (a workspace folds it); a guided symbol review in progress, whose keys live there, opens it. */
  defaultPanelOpen?: boolean;
  /**
   * « Nouveau poste »: the answer just created by hand. Once it is the one shown, its marks read and its page drawn, the
   * window opens and the pointing starts, as « Ajouter un repère » starts it: the next touch on the plan places its first
   * mark. Told once it started (`onArmed`); an answer that cannot be pointed (no right, another page drawn) waits.
   */
  armAddFor?: string | null;
  onArmed?: () => void;
  children: ReactNode;
}) {
  const reader = useMemo(() => given ?? createCountMarksReader(projectId), [given, projectId]);
  const answerId = answer?.answerId ?? null;
  const inScope = answer ? answer.scopePages.includes(page) : false;

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<"refused" | "error" | "changing" | null>(null);
  const [reloading, setReloading] = useState(false);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [refusedQuestion, setRefusedQuestion] = useState<CountMarksRefusedQuestion | null>(null);
  const [refusedNeighbours, setRefusedNeighbours] = useState<Record<string, CountMarkNeighbour>>({});
  // A command refused for the member's right (403) stops editing at once, for the screen, until a read started after it
  // says what the member may do: the latest read holds, in both directions.
  const [editStopped, setEditStopped] = useState(false);
  const readSeq = useRef(0);
  const stopSeq = useRef(0);
  const readStarted = useCallback(() => ++readSeq.current, []);
  const readApplied = useCallback((started: number) => {
    if (started > stopSeq.current) setEditStopped(false);
  }, []);
  // A point to centre once its page's sheet is drawn (the refused gesture's page, shown first).
  const [pendingCentre, setPendingCentre] = useState<{ page: number; point: CountMarkPoint } | null>(null);
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set());
  const [attempt, setAttempt] = useState(0);
  const [wantRemoved, setWantRemoved] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [proofAsked, setProofAsked] = useState(0);
  const [mode, setMode] = useState<CountMarksMode>({ kind: "idle" });
  const [question, setQuestion] = useState<CountMarksQuestion | null>(null);
  const [notice, setNotice] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [saving, setSaving] = useState(false);
  const [askWords, setAskWords] = useState(false);
  const [planFrame, setPlanFrame] = useState<CountMarksPlanFrame | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [refused, setRefused] = useState(false);
  const [dialog, setDialog] = useState<CountMarksDialog>(null);
  const reviewing = useCountSymbolReviewQueue()?.queue != null;
  const panel = useWorkspacePanelState(defaultPanelOpen || reviewing, COUNT_MARKS_PANEL_ID);
  // The items a mark of this answer may be given to: the other items of its reading, read from the server when the member
  // first asks to give one (whatever the table of items shows).
  const [destinations, setDestinations] = useState<Record<string, CountMarksTarget[]>>({});
  const frameRef = useRef<CountMarksPlanFrame | null>(null);
  frameRef.current = planFrame;

  // What is shown: a completion touches it only while it is still what started it.
  // Another quote version is another screen: a read started before it, by another reader, never lands on its marks.
  const screen = revisionVersion ? `${projectId}/${revisionVersion}` : projectId;
  const start = useCompletions({ screen, item: answerId, reading: String(page) });
  const shownRef = useRef({ answerId, page, inScope });
  useLayoutEffect(() => {
    shownRef.current = { answerId, page, inScope };
  });

  // A refusal belongs to the answer it was met on; a new answer is read from nothing. So is the same one when the quote
  // version it was sent to arrives or changes, without mounting the screen around it again (#1200).
  const [refusedFor, setRefusedFor] = useState({ answerId, revisionVersion });
  if (refusedFor.answerId !== answerId || refusedFor.revisionVersion !== revisionVersion) {
    setRefusedFor({ answerId, revisionVersion });
    if (refusedFor.revisionVersion !== revisionVersion) {
      setEditStopped(false);
      setDialog(null);
      setDestinations({});
    }
    setRefused(false);
    setLoaded(null);
    setRemoved(null);
    setSession(null);
    setActiveId(null);
    setMode({ kind: "idle" });
    setQuestion(null);
    setNotice("");
  }

  const withdraw = useCallback(() => {
    setRefused(true);
    setLoaded(null);
    setRemoved(null);
    setMode({ kind: "idle" });
    setQuestion(null);
    setDialog(null);
  }, []);
  const { withdrawForRight, refuse, refusedBy } = useCountMarksRefusals({ withdraw, onRefused });

  const readLots = useCallback((target: { answerId: string; page: number }, from: Loaded | null) =>
    readCountMarkLots(reader, target, from, symbolSearchItemId, sentRevision === undefined ? undefined : ["retained"]), [reader, sentRevision, symbolSearchItemId]);

  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const wantRemovedRef = useRef(wantRemoved);
  wantRemovedRef.current = wantRemoved;
  // The session as last written: every change of it goes through writeSession, so that two changes in one event see
  // each other.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const writeSession = useCallback((next: Session | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  /**
   * The page's lots and, when they are shown, its removed marks, at one revision: read again once while they differ,
   * then the screen says they are changing.
   */
  const readScreen = useCallback(async (target: { answerId: string; page: number }, withRemoved: boolean) => {
    for (let attempt = 0; ; attempt += 1) {
      const next = await readLots(target, null);
      if (!withRemoved) return { next, removed: null };
      const read = await reader.readPage({ answerId: target.answerId, page: target.page, states: ["removed"] });
      if (read.revision === next.view.revision) return { next, removed: removedOf(read) };
      if (attempt > 0) throw new ChangingMarksError();
    }
  }, [readLots, reader]);

  /** What is shown read again (its page and, if shown, its removed marks); what changed is said when asked. */
  const reload = useCallback(async (options: { say?: boolean } = {}) => {
    const target = shownRef.current;
    if (!target.answerId || !target.inScope) return null;
    const answer = target.answerId;
    const done = start({ screen, item: answer, reading: String(target.page) });
    setReloading(true);
    try {
      const started = readStarted();
      const { next, removed: read } = await readScreen({ answerId: answer, page: target.page }, wantRemovedRef.current);
      if (!done.current()) return null;
      const previous = loadedRef.current;
      setLoaded(next);
      readApplied(started);
      setRemoved(read);
      setFailure(null);
      if (options.say && previous && previous.answerId === next.answerId && previous.page === next.page) {
        const kept = sessionRef.current?.draft.answerId === answer ? sessionRef.current.draft.entries.length : 0;
        setNotice(countMarksChangeSentence(countMarksChange(previous.marks, next.marks), kept));
      }
      return next;
    } catch (error) {
      if (refusedBy(error, done) || !done.current()) return null;
      if (isChanging(error)) setNotice(TAKEOFF_COUNT_MARKS_READ_CHANGING_MESSAGE);
      setFailure(isChanging(error) ? "changing" : "error");
      return null;
    } finally {
      if (done.current()) setReloading(false);
    }
  }, [readApplied, readScreen, readStarted, refusedBy, screen, start]);
  const readAgain = useCallback(() => {
    void reload({ say: true });
  }, [reload]);

  // The page's marks, read when the answer or the page changes.
  useEffect(() => {
    if (!answerId || !inScope || refused) return;
    const done = start({ screen, item: answerId, reading: String(page) });
    let active = true;
    setReloading(true);
    const started = readStarted();
    readScreen({ answerId, page }, wantRemovedRef.current).then(({ next, removed: read }) => {
      if (!active || !done.current()) return;
      setLoaded(next);
      readApplied(started);
      setRemoved(read);
      setFailure(null);
      // The session of this member on this answer, kept for the tab.
      const value = sessionRef.current;
      const sessionOwner = revisionVersion ? `${next.view.viewerId}/${revisionVersion}` : next.view.viewerId;
      if (!value || value.draft.answerId !== answerId || value.viewerId !== sessionOwner) {
        writeSession({ viewerId: sessionOwner, draft: readSession(sessionOwner, answerId)
          ?? emptyCountMarkDraft(answerId, next.view.revision, newKey()) });
      }
    }).catch((error: unknown) => {
      if (refusedBy(error, done) || !active || !done.current()) return;
      setFailure(isChanging(error) ? "changing" : "error");
    }).finally(() => {
      if (active && done.current()) setReloading(false);
    });
    return () => {
      active = false;
    };
  }, [answerId, page, inScope, refused, readApplied, readScreen, readStarted, refusedBy, screen, start, writeSession, attempt, revisionVersion]);

  const current = loaded && loaded.answerId === answerId && loaded.page === page ? loaded : null;
  // A reading consulted only is drawn from the server's revision alone: the tab's stored session stays apart, untouched.
  const draft = !readOnly && session && session.draft.answerId === answerId ? session.draft : null;

  // While a save is on its way, a member goes on making gestures; the gestures being sent are not changed until it ends.
  const savingRef = useRef(false);
  const inFlightRef = useRef<ReadonlySet<string>>(new Set());
  /**
   * A change of the session shown, stored for the tab; refused (and said) when it would change a gesture being sent,
   * whatever the path (a key, a dialog, a question): only the save's own reply changes those. Returns whether it applied.
   */
  const updateDraft = useCallback((change: (draft: CountMarkDraft) => CountMarkDraft,
    options: { bySave?: boolean; discard?: boolean } = {}) => {
    const value = sessionRef.current;
    if (!value) return false;
    // While editing is stopped (no right, or a refusal of it not yet answered by a read), no path adds a gesture: a
    // crosshair, a dialog or a question opened before included. Only the save's own reply and a discard change it.
    if (!options.bySave && !options.discard && !canEditRef.current) {
      setNotice("Un opérateur du métré de l'affaire peut corriger ces repères.");
      return false;
    }
    // A session begins on the revision read last: an empty one never carries an older one.
    const read = loadedRef.current;
    const base = value.draft.entries.length || !read || read.answerId !== value.draft.answerId ? value.draft
      : { ...value.draft, revision: read.view.revision };
    const next = change(base);
    if (!options.bySave && changesPendingCountMarkSave(base, next, inFlightRef.current)) {
      setNotice(IN_FLIGHT_NOTICE);
      return false;
    }
    // One save's limit holds for every path: a gesture more would make a session no save takes.
    if (!options.bySave && next.entries.length > COUNT_MARKS_EDIT_LIMIT && next.entries.length > base.entries.length) {
      setNotice(SESSION_FULL_NOTICE);
      return false;
    }
    storeSession(value.viewerId, next);
    writeSession({ ...value, draft: next });
    return true;
  }, [writeSession]);

  /** Whether a gesture would change a mark added by a gesture being sent; said, and refused, then. */
  const touchesInFlight = useCallback((markId: string | null | undefined) => {
    if (!markId || !isDraftMarkId(markId) || !inFlightRef.current.has(markId.slice("draft:".length))) return false;
    setNotice(IN_FLIGHT_NOTICE);
    return true;
  }, []);

  // A page closed or reloaded with gestures not saved asks to keep or leave them (the session stays for the tab).
  const unsaved = (draft?.entries.length ?? 0) > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const shown = useMemo(() => (current ? shownCountMarks(current.marks, draft, page) : []), [current, draft, page]);
  // A gesture on a removed mark is judged against the removed marks read with the page.
  const staleEntries = useMemo(() => staleDraftEntries(draft, [...(current?.marks ?? []), ...(removed?.marks ?? [])], page),
    [current, draft, page, removed]);

  const recorded = current?.view.geometry ?? null;
  const drawn = planFrame && planFrame.page === page ? planFrame : null;
  const drawnSize = drawn?.size ?? null;
  const pageSize = useMemo<CountMarkPageSize | null>(() => (recorded ? { width: recorded.width, height: recorded.height } : drawnSize),
    [drawnSize, recorded]);
  const pointingBlocked = recorded && drawn && !sameCountPage(recorded, drawn.size)
    ? "Ce plan ne correspond plus à la page sur laquelle ces repères ont été posés : ils se consultent sans pointer." : null;
  const canEdit = Boolean(current?.view.edit.allowed) && !refused && !readOnly && !editStopped;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  const markOf = useCallback((markId: string | null) => (markId ? shown.find((mark) => mark.markId === markId) ?? null : null), [shown]);
  const describe = useCallback((mark: CountMarkShown) => {
    const index = shown.indexOf(mark);
    return `Repère ${index + 1}, page ${page}, ${mark.origin === "manual" ? "ajouté à la main" : symbolSearchProposal(mark.mark) ? "proposé par recherche d'un exemple" : "proposé par l'analyse"} : `
      + `${COUNT_MARK_SHOWN_STATE_LABELS[mark.state].toLowerCase()}${mark.unsaved ? " (non enregistré)" : ""}`;
  }, [page, shown]);

  const setPanel = panel.set;
  const select = useCallback((markId: string | null, options: { centre?: boolean; announce?: boolean; inspect?: boolean } = {}) => {
    setActiveId(markId);
    const mark = markOf(markId);
    if (mark && options.centre !== false) bringMark(frameRef.current, mark);
    if (mark && options.announce !== false) setAnnouncement(describe(mark));
    // A mark chosen on the plan shows what it holds: the marks' window opens on it, its proof unfolded.
    if (mark && options.inspect) {
      setPanel(true);
      setProofAsked((count) => count + 1);
    }
  }, [describe, markOf, setPanel]);

  const listed = useMemo(() => shown.filter((mark) => mark.state !== "removed" && mark.state !== "withdrawn"), [shown]);
  const step = useCallback((by: -1 | 1 | "first" | "last") => {
    if (!listed.length) return;
    const index = listed.findIndex((mark) => mark.markId === activeId);
    const next = by === "first" ? 0 : by === "last" ? listed.length - 1
      : index < 0 ? (by > 0 ? 0 : listed.length - 1) : Math.min(listed.length - 1, Math.max(0, index + by));
    select(listed[next]!.markId);
  }, [activeId, listed, select]);

  const refuseGesture = useCallback(() => {
    if (!current) return true;
    if (!canEdit) {
      setNotice(current.view.edit.reason === "sent" ? TAKEOFF_COUNT_MARKS_PLAN_SENT_MESSAGE
        : current.view.edit.reason === "replaced" || readOnly ? "Une lecture plus récente de ce poste sur ce plan a remplacé celle-ci : ses repères se consultent seulement."
          : "Un opérateur du métré de l'affaire peut corriger ces repères.");
      return true;
    }
    return false;
  }, [canEdit, current, readOnly]);

  const startAdd = useCallback(() => {
    if (refuseGesture()) return;
    if (pointingBlocked || !drawn) {
      setNotice(pointingBlocked ?? "Le plan n'est pas affiché : un repère se pose sur la page dessinée.");
      return;
    }
    // By the keyboard, a mark starts at the centre of the part of the page in the frame: none, and none is placed.
    const region = drawn.visible();
    if (!region) {
      setNotice(NOTHING_IN_FRAME_NOTICE);
      return;
    }
    setMode({ kind: "add", point: { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } });
    setAnnouncement("Ajout d'un repère : flèches pour déplacer le réticule, Entrée pour poser, Échap pour quitter.");
  }, [drawn, pointingBlocked, refuseGesture]);

  const startMove = useCallback((markId?: string | null) => {
    if (refuseGesture()) return;
    const mark = markOf(markId ?? activeId);
    if (!mark) {
      setNotice("Choisissez d'abord le repère à déplacer.");
      return;
    }
    if (pointingBlocked || !drawn) {
      setNotice(pointingBlocked ?? "Le plan n'est pas affiché : un repère se déplace sur la page dessinée.");
      return;
    }
    if (!drawn.visible()) {
      setNotice(NOTHING_IN_FRAME_NOTICE);
      return;
    }
    if (mark.state !== "retained" && mark.state !== "proposed" && mark.state !== "to_attribute") {
      setNotice("Retenez d'abord ce repère pour le déplacer.");
      return;
    }
    setActiveId(mark.markId);
    setMode({ kind: "move", markId: mark.markId, point: { x: mark.x, y: mark.y } });
    setAnnouncement("Déplacement du repère : flèches pour le déplacer, Entrée pour le poser, Échap pour annuler.");
  }, [activeId, drawn, markOf, pointingBlocked, refuseGesture]);

  const movePointer = useCallback((point: CountMarkPoint) => {
    setMode((value) => (value.kind === "idle" ? value : { ...value, point }));
  }, []);

  const cancelMode = useCallback(() => {
    setMode({ kind: "idle" });
    setQuestion(null);
  }, []);

  const geometryForAdd = useCallback((): TakeoffCountPageGeometry | null => {
    if (current?.view.geometry || !drawn?.geometry) return null;
    return countPageGeometry(drawn.geometry);
  }, [current, drawn]);

  const others = useCallback((mark: CountMarkShown) =>
    Object.fromEntries((mark.mark?.others ?? []).map((other) => [other.answerId, other.revision])), []);

  /** Puts a gesture in the session; whether it took it (its reason is said when it did not: updateDraft). */
  const commit = useCallback((kind: CountMarksQuestion["kind"], mark: CountMarkShown | null, point: CountMarkPoint,
    word: CountMarkObjectAnswer) => {
    const intentKey = newKey();
    if (kind === "add") {
      const key = newKey();
      if (!updateDraft((value) => draftAdd(value, { key, page, point, geometry: geometryForAdd(), distinct: word?.object === "distinct" }, intentKey))) return false;
      setActiveId(`draft:${key}`);
      setAnnouncement(`Repère ajouté page ${page}, non enregistré.`);
      return true;
    }
    if (!mark) return false;
    if (kind === "move") {
      if (!updateDraft((value) => draftMove(value, { id: newKey(), markId: mark.markId, page, state: mark.state, point,
        distinct: word?.object === "distinct", others: others(mark) }, intentKey))) return false;
      setAnnouncement(`Repère déplacé page ${page}, non enregistré.`);
      return true;
    }
    const restoredTo = mark.mark?.priorState ?? "proposed";
    // A removed mark restored from the removed list is not in the page's lots: the session keeps it as read, to show it.
    const asRead = kind === "restore" && mark.mark && !current?.marks.some(({ markId }) => markId === mark.markId) ? mark.mark : null;
    if (!updateDraft((value) => draftDecide(value, { id: newKey(), op: kind, markId: mark.markId, page, state: mark.state, restoredTo,
      word, mark: asRead, symbolCandidate: kind === "retain" && symbolSearchProposal(mark.mark) ? true : undefined }, intentKey))) return false;
    setAnnouncement(word?.object === "same" ? "Même objet qu'un repère retenu, non enregistré."
      : kind === "retain" ? "Repère retenu, non enregistré." : "Repère rétabli, non enregistré.");
    return true;
  }, [current, geometryForAdd, others, page, updateDraft]);

  /** A gesture near a retained mark asks the member's word first; elsewhere it goes into the session at once. */
  const propose = useCallback((kind: CountMarksQuestion["kind"], mark: CountMarkShown | null, point: CountMarkPoint) => {
    const neighbours = retainedNeighbours(shown, point, pageSize, mark?.markId ?? null);
    if (neighbours.length) {
      setQuestion({ kind, mark, point, neighbours });
      return "asked" as const;
    }
    return commit(kind, mark, point, null) ? "added" as const : null;
  }, [commit, pageSize, shown]);

  const place = useCallback((point?: CountMarkPoint) => {
    if (mode.kind === "idle") return;
    // Placed by the keyboard (no point given), a mark needs a part of the page in the frame.
    if (!point && !frameRef.current?.visible()) {
      setNotice(NOTHING_IN_FRAME_NOTICE);
      return;
    }
    const at = point ?? mode.point;
    if (mode.kind === "add") propose("add", null, at);
    else if (!touchesInFlight(mode.markId)) propose("move", markOf(mode.markId), at);
    setMode({ kind: "idle" });
  }, [markOf, mode, propose, touchesInFlight]);

  const addAt = useCallback((point: CountMarkPoint, expected?: { answerId: string; page: number }) => {
    // Asked for another reading or page than the one shown now (a shape linked while the member moved on): nothing added.
    if (expected && (answer?.answerId !== expected.answerId || page !== expected.page)) return null;
    if (refuseGesture()) return null;
    if (pointingBlocked || !drawn) {
      setNotice(pointingBlocked ?? "Le plan n'est pas affiché : un repère se pose sur la page dessinée.");
      return null;
    }
    setMode({ kind: "idle" });
    return propose("add", null, point);
  }, [answer?.answerId, drawn, page, pointingBlocked, propose, refuseGesture]);

  const answerQuestion = useCallback((word: CountMarkObjectAnswer | "cancel") => {
    const asked = question;
    setQuestion(null);
    if (!asked || word === "cancel") return;
    // « Same object » for an add or a move: nothing is added or moved there; the retained mark stands for it.
    if (word?.object === "same" && (asked.kind === "add" || asked.kind === "move")) {
      setAnnouncement("Même objet qu'un repère retenu : rien n'est ajouté.");
      return;
    }
    // The same object as an addition not saved yet: the addition is withdrawn and the mark retained stands for the object
    // (an unsaved mark has no identity the command could name). Another retained neighbour still asks its own word.
    if (word?.object === "same" && isDraftMarkId(word.sameAs)) {
      const addition = word.sameAs;
      // An addition being sent is not withdrawn: the member answers again once it is saved.
      const withdrawn = updateDraft((value) => draftRemove(value, { id: newKey(), markId: addition, page, state: "retained",
        reason: "duplicate", note: null }, newKey()));
      if (!withdrawn) return;
      const others = asked.neighbours.filter((neighbour) => neighbour.markId !== addition);
      if (others.length) setQuestion({ ...asked, neighbours: others });
      else commit(asked.kind, asked.mark, asked.point, null);
      setAnnouncement("Même objet que votre ajout non enregistré : l'ajout est retiré.");
      return;
    }
    commit(asked.kind, asked.mark, asked.point, word);
  }, [commit, page, question, updateDraft]);

  const remove = useCallback((markId: string, reason: TakeoffCountMarkRemovalReason, note: string | null) => {
    if (refuseGesture() || touchesInFlight(markId)) return;
    const mark = markOf(markId);
    if (!mark) return;
    const removed = updateDraft((value) => draftRemove(value, { id: newKey(), markId, page, state: mark.state, reason, note,
      symbolCandidate: symbolSearchProposal(mark.mark) ? true : undefined }, newKey()));
    if (removed) setAnnouncement(`Repère retiré page ${page}, non enregistré.`);
  }, [markOf, page, refuseGesture, touchesInFlight, updateDraft]);

  // Several marks removed at once (the legend's, a shared band's duplicates, a symbol search's doubtful copies): one batch,
  // refused whole when the draft it makes would pass one save's limit, so no mark disappears that could not be saved.
  const removeLegendMarks = useCallback((markIds: readonly string[], removal?: CountMarksRemoval): CountMarksGestures => {
    if (!markIds.length || refuseGesture() || pointingBlocked || savingRef.current) return null;
    const selected = new Set(markIds);
    const targets = listed.filter(({ markId, mark, state }) => mark && canRemoveRecordedCountMark(state) && selected.has(markId));
    const session = sessionRef.current;
    if (!session || session.draft.answerId !== answerId || targets.length !== selected.size) return null;
    const intent = newKey(), ids = targets.map(newKey);
    const next = targets.reduce((draft, mark, index) => draftRemove(draft, {
      id: ids[index]!, markId: mark.markId, page, state: mark.state,
      reason: removal?.duplicates?.has(mark.markId) ? "duplicate" : removal?.reason ?? "legend_or_detail", note: removal?.note ?? null,
    }, intent), session.draft);
    if (!countMarksEditRequestSchema.safeParse(draftCommand(next)).success) {
      setNotice(removal ? "Ce retrait dépasse la taille d'un enregistrement. Enregistrez les modifications en cours, puis retirez ces repères."
        : "Ce retrait dépasse la taille d'un enregistrement. Enregistrez les modifications en cours ou encadrez une zone plus petite.");
      return null;
    }
    if (!updateDraft((current) => ({ ...next, revision: current.revision }))) return null;
    const removed = `${targets.length} repère${targets.length > 1 ? "s" : ""}`;
    setAnnouncement(removal?.reason === "not_this_item"
      ? `${removed} ${targets.length > 1 ? "écartés" : "écarté"}${removal.duplicates?.size ? "" : " avec le motif Pas ce poste"}, à enregistrer.`
      : `${removed} ${targets.length > 1 ? "retirés" : "retiré"}${removal ? "" : " dans la légende"}, à enregistrer.`);
    return ids;
  }, [answerId, listed, page, pointingBlocked, refuseGesture, updateDraft]);
  const removeMarks = useCallback((markIds: readonly string[], reason: "legend_or_detail" | "not_this_item") =>
    removeLegendMarks(markIds, reason === "legend_or_detail" ? undefined : { reason, note: null }), [removeLegendMarks]);

  // Several proposals retained at once (a zone of the sheet kept): the batch's rule is the removals', and a proposal that
  // holds a question (a possible twin, a doubt, another item's) is never decided for the member.
  const retainMarks = useCallback((markIds: readonly string[]): CountMarksGestures => {
    const session = sessionRef.current;
    if (!markIds.length || refuseGesture() || pointingBlocked || savingRef.current || !pageSize) return null;
    const selected = new Set(markIds);
    const questions = countMarkZoneQuestions(shown, pageSize);
    const targets = shown.filter((mark) => mark.mark && selected.has(mark.markId) && mark.state === "proposed" && !questions.has(mark.markId));
    if (!session || session.draft.answerId !== answerId || targets.length !== selected.size) return null;
    const intent = newKey(), ids = targets.map(newKey);
    const next = targets.reduce((draft, mark, index) => draftDecide(draft, { id: ids[index]!, op: "retain", markId: mark.markId, page,
      state: mark.state, restoredTo: mark.state, word: null }, intent), session.draft);
    if (!countMarksEditRequestSchema.safeParse(draftCommand(next)).success) {
      setNotice(SESSION_FULL_NOTICE);
      return null;
    }
    if (!updateDraft((current) => ({ ...next, revision: current.revision }))) return null;
    setAnnouncement(`${plural(targets.length, "repère gardé", "repères gardés")}, à enregistrer.`);
    return ids;
  }, [answerId, page, pageSize, pointingBlocked, refuseGesture, shown, updateDraft]);

  const removedMarks = removed?.marks;
  const decide = useCallback((op: "retain" | "restore", markId?: string | null) => {
    if (refuseGesture()) return;
    const id = markId ?? activeId;
    const fromRemoved = removedMarks?.find((mark) => mark.markId === id);
    const mark = markOf(id ?? null) ?? (fromRemoved ? { markId: fromRemoved.markId, x: fromRemoved.x, y: fromRemoved.y,
      state: fromRemoved.state, origin: fromRemoved.origin, mark: fromRemoved, unsaved: false } satisfies CountMarkShown : null);
    if (!mark) {
      setNotice(op === "retain" ? "Choisissez d'abord le repère à retenir." : "Choisissez d'abord le repère à rétablir.");
      return;
    }
    if (op === "retain" && !(mark.state === "proposed" || mark.state === "to_attribute" || mark.state === "pending")) {
      setNotice("Seul un repère proposé, à attribuer ou d'une nouvelle lecture se retient.");
      return;
    }
    if (op === "restore" && mark.state !== "removed") {
      setNotice("Seul un repère retiré se rétablit.");
      return;
    }
    // A retain or a restore leaving the mark retained beside a retained one asks the member's word.
    // A proposal restored on a page the session declares verified would leave it undecided: the verification stands first.
    const restoredTo = mark.mark?.priorState ?? "proposed";
    if (op === "restore" && UNDECIDED_STATES.includes(restoredTo)
      && draft?.entries.some((entry) => entry.gesture.op === "verify" && entry.page === page)) {
      setNotice(`La page ${page} est déclarée vérifiée dans vos modifications : annulez cette déclaration pour y rétablir un repère à décider.`);
      return;
    }
    const restoresRetained = op === "retain" || restoredTo === "retained";
    if (restoresRetained) propose(op, mark, mark);
    else commit(op, mark, mark, null);
  }, [activeId, commit, draft, markOf, page, propose, refuseGesture, removedMarks]);

  const reattribute = useCallback(async (markId: string, target: CountMarksTarget) => {
    if (refuseGesture()) return;
    // A mark not saved yet has no identity the command could name: it is saved first.
    if (isDraftMarkId(markId)) {
      setNotice(UNSAVED_REATTRIBUTION_NOTICE);
      return;
    }
    const mark = markOf(markId);
    if (!mark || !answerId) return;
    const done = start({ screen, item: answerId, reading: String(page) });
    try {
      // The target's marks revision on this page: the command names it, and a page it did not read is refused here.
      const read = await reader.readPage({ answerId: target.answerId, page, limit: 1 });
      if (!done.current()) return;
      const given = updateDraft((value) => draftReattribute(value, { id: newKey(), markId, page, state: mark.state,
        toAnswerId: target.answerId, toRevision: read.revision, distinct: false }, newKey()));
      if (given) setAnnouncement(`Repère affecté à « ${target.label} », non enregistré.`);
    } catch (error) {
      if (isRightRefusal(error)) {
        if (done.ownScreen()) withdrawForRight(error);
        return;
      }
      if (!done.current()) return;
      setNotice(isTakeoffApiError(error) && error.status === 404 ? `« ${target.label} » n'a pas de lecture sur cette page : le repère ne peut pas lui être affecté.`
        : "Le poste choisi n'a pas pu être lu. Réessayez.");
    }
  }, [answerId, markOf, page, reader, refuseGesture, screen, start, updateDraft, withdrawForRight]);

  const { undecidedOn, verifyPage } = useCountMarksPageVerification({ current, page, draft, drawn, pointingBlocked, shown,
    refuseGesture, updateDraft, setNotice, setAnnouncement });

  const openDialog = useCallback((kind: "remove" | "reattribute", markId?: string | null) => {
    if (refuseGesture()) return;
    const mark = markOf(markId ?? activeId);
    if (!mark) {
      setNotice(kind === "remove" ? "Choisissez d'abord le repère à retirer." : "Choisissez d'abord le repère à affecter.");
      return;
    }
    if (kind === "remove" && (mark.state === "removed" || mark.state === "withdrawn")) {
      setNotice("Ce repère est déjà retiré.");
      return;
    }
    if (mark.state === "pending") {
      setNotice("Ce repère d'une nouvelle lecture n'est encore à aucun poste : retenez-le d'abord.");
      return;
    }
    if (kind === "reattribute" && isDraftMarkId(mark.markId)) {
      setNotice(UNSAVED_REATTRIBUTION_NOTICE);
      return;
    }
    setActiveId(mark.markId);
    if (kind === "remove") {
      setDialog({ kind, markId: mark.markId });
      return;
    }
    const open = (read: readonly CountMarksTarget[]) => {
      // The command accepts a destination whose answer read the mark's page.
      const known = read.filter((target) => target.scopePages.includes(page));
      if (!known.length) setNotice("Aucun autre poste de cette lecture ne peut recevoir ce repère.");
      else setDialog({ kind, markId: mark.markId });
    };
    // A mark another answer already retains goes nowhere: the command refuses its transfer (to that answer as to any).
    if (mark.mark?.others.some((other) => other.state === "retained")) {
      setNotice("Ce repère est déjà retenu pour un autre poste de cette lecture : il ne s'affecte pas.");
      return;
    }
    if (answerId && destinations[answerId]) {
      open(destinations[answerId]);
      return;
    }
    if (!answerId) return;
    const done = start({ screen, item: answerId, reading: String(page) });
    reader.readTargets({ answerId }).then((read) => {
      if (!done.ownScreen()) return;
      // Kept by answer: a late reply for another answer never replaces the destinations of the dialog open now.
      setDestinations((known) => ({ ...known, [read.answerId]: read.targets }));
      if (done.current()) open(read.targets);
    }).catch((error: unknown) => {
      if (refusedBy(error, done)) return;
      if (done.current()) setNotice("Les postes de cette lecture n'ont pas pu être lus. Réessayez.");
    });
  }, [activeId, answerId, destinations, markOf, page, reader, refuseGesture, refusedBy, screen, start]);

  const { withoutEntry, withoutEntries, giveDistinct, answerRefused, discard } = useCountMarksSessionEntries({ answerId, current, refusedQuestion,
    setRefusedQuestion, setAskWords, setNotice, undecidedOn, updateDraft, sessionRef, inFlightRef, savingRef });

  const { rebase, loadNamed } = useCountMarksSaveRecovery({ reader, readLots, reload, refusedBy, withdrawForRight, updateDraft,
    sessionRef, loadedRef, setLoaded, setNotice, setRefusedNeighbours });

  /** A point of a page brought to the centre: that page's sheet shown first when it is another one. */
  const centreOn = useCallback((onPage: number, point: CountMarkPoint) => {
    const frameNow = frameRef.current;
    if (frameNow && frameNow.page === onPage) {
      bringMark(frameNow, point);
      return;
    }
    setPendingCentre({ page: onPage, point });
    showPage?.(onPage);
  }, [showPage]);
  useEffect(() => {
    // Once that page's sheet is drawn, not while its render is still pending.
    if (!pendingCentre || !planFrame || planFrame.page !== pendingCentre.page || !planFrame.painted) return;
    bringMark(planFrame, pendingCentre.point);
    setPendingCentre(null);
  }, [pendingCentre, planFrame]);

  const save = useCallback(async () => {
    const session_ = sessionRef.current;
    if (!draft?.entries.length || !session_ || savingRef.current || refuseGesture()) return;
    const invalid = invalidViewDecision(draft);
    if (invalid) {
      setNotice(invalid.gesture.op === "restore"
        ? `Le justificatif de la page ${invalid.page} est à vérifier. Annulez ce rétablissement et contrôlez à nouveau le lien.`
        : `Le rapprochement de la page ${invalid.page} est à refaire. Annulez ce retrait et comparez à nouveau les deux repères.`);
      return;
    }
    // Never a batch the command must refuse: a page the session declares verified while a mark of it is still to decide,
    // judged on every page it verifies at the revision it is sent on (the revision read last, the session rebased on it).
    for (const entry of draft.entries) {
      if (entry.gesture.op !== "verify") continue;
      const left = undecidedOn(draft, entry.page);
      if (left === null && entry.page === page) {
        setNotice(`La page ${page} a d'autres repères à lire : chargez la suite avant d'enregistrer sa vérification.`);
        return;
      }
      if (left !== null && left > 0) {
        setNotice(`La page ${entry.page} est déclarée vérifiée mais un repère y reste à décider : décidez-le ou annulez la déclaration.`);
        return;
      }
    }
    // The reply belongs to the member and the answer that started the save, whatever is shown when it comes.
    const viewerId = session_.viewerId;
    const savedAnswer = draft.answerId;
    const done = start({ screen, item: savedAnswer });
    /** A change of that member's session on that answer: the one shown while it is, else the one kept for the tab. */
    const settle = (change: (value: CountMarkDraft) => CountMarkDraft) => {
      const value = sessionRef.current;
      if (done.current() && value?.viewerId === viewerId && value.draft.answerId === savedAnswer) {
        updateDraft(change, { bySave: true });
        return;
      }
      const stored = readSession(viewerId, savedAnswer);
      if (stored) storeSession(viewerId, change(stored));
    };
    // The gestures sent, in the command's order (a refusal names a gesture by its place in it).
    const sentEntries = draftCommandEntries(draft);
    const sent = new Set(sentEntries.map(({ id }) => id));
    savingRef.current = true;
    inFlightRef.current = sent;
    setInFlight(sent);
    setSaving(true);
    setAskWords(false);
    setRefusedQuestion(null);
    const command = draftCommand(draft);
    try {
      const result = await reader.edit(command);
      const answerSummary = result.summaries[savedAnswer];
      // Only what was sent is cleared, on the revision the command gave: a gesture made meanwhile stays to be saved.
      settle((value) => ({ ...value, revision: result.revisions[savedAnswer] ?? value.revision, intentKey: newKey(),
        entries: value.entries.filter(({ id }) => !sent.has(id)) }));
      // What reads the marks of every answer the command named reads again, for their items, while this is the screen
      // that saved: a reattribution reopens its target's acceptance too.
      if (done.ownScreen()) {
        const itemOf = (other: string) => other === savedAnswer ? null
          : ((destinations[savedAnswer] ?? []).find((target) => target.answerId === other)?.itemId
            ?? current?.marks.flatMap((value) => value.others).find((value) => value.answerId === other)?.itemId ?? null);
        onSaved?.(Object.keys(command.revisions).map((other) => ({ answerId: other, itemId: itemOf(other) })));
      }
      if (!done.current()) return;
      setNotice(`${draft.entries.length > 1 ? `${draft.entries.length} modifications enregistrées` : "Modification enregistrée"}.`);
      setAnnouncement(answerSummary ? `Enregistré : ${answerSummary.retained} repère${answerSummary.retained > 1 ? "s" : ""} retenu${answerSummary.retained > 1 ? "s" : ""}.`
        : "Enregistré.");
      setHistoryVersion((value) => value + 1);
      await reload();
    } catch (error) {
      const code = isTakeoffApiError(error) ? error.code : null;
      if (code === "TAKEOFF_MARKS_INTENT_CONFLICT") settle((value) => ({ ...value, intentKey: newKey() }));
      // A failure obeys the same rule: what is shown hears of it only while it is still the saved answer. A refusal of the
      // member's right (a session lost, an operator no longer) for this screen reads what is shown again at once: it
      // withdraws the marks, or offers no gesture, whatever answer is shown now.
      if (isRightRefusal(error) && done.ownScreen()) {
        // A lost session withdraws at once; a 403 stops editing at once, whatever the read that follows says, and that
        // read then decides what the member may still see (the 403 may come from the affaire's read check before the edit).
        if (isTakeoffApiError(error) && error.status === 401) {
          withdrawForRight(error);
          return;
        }
        // Every read started from now on decides the edit right again (readApplied).
        stopSeq.current = ++readSeq.current;
        setEditStopped(true);
        setMode({ kind: "idle" });
        if (!done.current()) {
          void reload();
          return;
        }
      }
      if (!done.current()) return;
      if (code === "TAKEOFF_MARKS_REVISION_CONFLICT") {
        // Read again, say what changed, keep every gesture: they are saved again on what was read.
        setAskWords(false);
        const next = await reload({ say: true });
        if (next && done.current()) await rebase(next, done);
        if (done.current()) setHistoryVersion((value) => value + 1);
        return;
      }
      if (code === "TAKEOFF_MARKS_OBJECT_DUPLICATE") {
        // The database names the gesture and the retained marks beside it: the member answers about each, each one loaded.
        const named = isTakeoffApiError(error) ? countMarkDuplicateDetailSchema.safeParse(error.details) : null;
        const entry = named?.success ? sentEntries[named.data.gesture - 1] : undefined;
        if (named?.success && entry) {
          // A reattribution is refused beside the marks its target retains: those are read from the target's page.
          const of = entry.gesture.op === "reattribute" ? entry.gesture.to_answer_id : savedAnswer;
          setRefusedNeighbours({});
          setRefusedQuestion({ entryId: entry.id, op: entry.gesture.op, twins: named.data.twins,
            additions: named.data.addedKeys.map((key) => draftMarkId(key)), answerId: of, page: entry.page });
          void loadNamed(named.data.twins, done, of, entry.page);
        } else setAskWords(true);
      }
      setNotice(refusalSentence(error));
      if (isTakeoffApiError(error) && [401, 403, 404, 409].includes(error.status) && code !== "TAKEOFF_MARKS_OBJECT_DUPLICATE") {
        // A right lost, an answer replaced, a plan sent meanwhile: what the member may do is read again.
        await reload();
      }
    } finally {
      savingRef.current = false;
      inFlightRef.current = new Set();
      setInFlight(new Set());
      setSaving(false);
    }
  }, [current, destinations, draft, loadNamed, onSaved, page, rebase, refuseGesture, reader, reload, screen, start, undecidedOn,
    updateDraft, withdrawForRight]);

  // One read per cursor: a second click on the same lot reads nothing, and a lot is appended once, after its cursor.
  const lotsCursor = useRef<string | null>(null);
  const loadMore = useCallback(() => {
    const cursor = current?.nextAfter;
    if (!current || !cursor || !answerId || lotsCursor.current === cursor) return;
    lotsCursor.current = cursor;
    const done = start({ screen, item: answerId, reading: String(page) });
    setReloading(true);
    const started = readStarted();
    readLots({ answerId, page }, current).then(async (next) => {
      if (!done.current() || loadedRef.current?.nextAfter !== cursor) return;
      if (next.view.revision !== current.view.revision) {
        // Read at another revision: the screen is read again, its removed marks included, and the member told.
        if (wantRemovedRef.current) {
          await reload({ say: true });
          return;
        }
        const kept = sessionRef.current?.draft.answerId === answerId ? sessionRef.current.draft.entries.length : 0;
        setNotice(countMarksChangeSentence(countMarksChange(current.marks, next.marks), kept));
      }
      setLoaded(next);
      readApplied(started);
    }).catch((error: unknown) => {
      if (refusedBy(error, done) || !done.current()) return;
      setNotice("La suite des repères n'a pas pu être lue.");
    }).finally(() => {
      if (lotsCursor.current === cursor) lotsCursor.current = null;
      if (done.current()) setReloading(false);
    });
  }, [answerId, current, page, readApplied, readLots, readStarted, refusedBy, reload, screen, start]);

  const { showRemoved, loadMoreRemoved } = useCountMarksRemoved({ answerId, inScope, page, removed, reader, screen, start,
    refusedBy, readAgain, setRemoved, setWantRemoved, setNotice, wantRemovedRef, loadedRef });

  // The destinations the command accepts for a mark of this page: an answer that read it.
  const shownTargets = useMemo(() => (answerId && destinations[answerId]
    ? destinations[answerId].filter((target) => target.scopePages.includes(page)) : []), [answerId, destinations, page]);
  // The labels given, kept while their content is the same: a screen builds them anew at each of its renders (a step of a
  // pan or a zoom of the plan is one), and the marks drawn and every reader of the scope would be made again for nothing.
  const [labelsKept, setLabelsKept] = useState(labelsGiven);
  if (!sameLabels(labelsKept, labelsGiven)) setLabelsKept(labelsGiven);
  const itemLabels = useMemo(() => ({ ...labelsKept, ...Object.fromEntries(shownTargets.map(({ itemId, label }) => [itemId, label])) }),
    [labelsKept, shownTargets]);

  const sentRevisionChanged = current && sentRevision !== undefined && current.view.revision !== sentRevision;
  const status: CountMarksStatus = !answer ? "none" : refused ? "refused" : !inScope ? "outside" : sentRevisionChanged ? "sent-changed"
    : current ? "ready" : failure === "error" ? "error" : failure === "changing" ? "changing" : "loading";

  // « Nouveau poste »: the poste just created is pointed as soon as it can be, once.
  const armable = Boolean(armAddFor) && armAddFor === answerId && status === "ready" && canEdit && Boolean(drawn) && !pointingBlocked;
  const setPanelOpen = panel.set;
  useEffect(() => {
    if (!armable) return;
    onArmed?.();
    setPanelOpen(true);
    startAdd();
  }, [armable, onArmed, setPanelOpen, startAdd]);

  const value: CountMarksContextValue = {
    status, answer, page, loaded: current, reloading, readFailed: failure !== null, shown, removed, draft, staleEntries, askWords, activeId, mode, question,
    notice, announcement, saving, canEdit, pointingBlocked, planFrame: drawn, itemLabels, targets: shownTargets, historyVersion, pageSize,
    summary: current?.view.summary ?? null, reader, refusedQuestion, refusedNeighbours, centreOn, answerRefused, inFlight, loadMoreRemoved,
    retry: () => {
      setFailure(null);
      setAttempt((value) => value + 1);
    },
    dialog, panel, proofAsked, openDialog, closeDialog: () => setDialog(null),
    refuse, setPlanFrame, select, step, startAdd, startMove, movePointer, place, addAt, cancelMode, answerQuestion, remove, removeLegendMarks, removeMarks, retainMarks, decide, reattribute,
    verifyPage, pageLeft: undecidedOn(draft, page), withoutEntry, withoutEntries, giveDistinct, save, discard, loadMore, showRemoved,
    dismissNotice: () => setNotice(""),
    start, screen, readAgain,
  };
  return (
    <CountMarksContext.Provider value={value}>
      <CountMarksDisplayProvider><CountZoneReviewProvider>{children}</CountZoneReviewProvider></CountMarksDisplayProvider>
    </CountMarksContext.Provider>
  );
}
