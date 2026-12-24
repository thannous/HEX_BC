"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { workspaceContent, type WorkspacePanelControl, type WorkspacePanelProps } from "@/components/workspace";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { fetchQuestionStrokes, sendReviewAnswer } from "@/lib/takeoff/vectors/review-questions-client";
import type { ReviewAnswerCommand } from "@/lib/takeoff/vectors/review-questions-contracts";

import type { TakeoffVectorViews, View } from "../AtelierVectorViews";
import type { WorkshopAim } from "../useWorkshopBring";
import { QuestionStrokesLayer } from "./QuestionStrokesLayer";
import { AnswersBar, ReviewQuestionsPanel, type StrokesState } from "./ReviewQuestionsPanel";
import { answersLeft, entryAfter, entryAt, entryDrawing, entryStrokes, penColour, penNames, questionEntries, strokesBox, type QuestionAnswer, type QuestionEntry,
  type QuestionTarget } from "./review-questions-model";
import { useQuestionList } from "./useQuestionList";

/** What on the plan the questions never interrupt: its sheet does not turn, its view does not move. */
export type QuestionsBlocker = "room" | "trace" | "surface" | "scale";
/** A second tap of the same gesture never answers the question that comes next under the finger. */
const DOUBLE_TAP_MS = 500;

/** An answer asked: for which entry as it was then, and whether it takes the last one back. */
type Asked = { command: ReviewAnswerCommand; from: QuestionEntry; undoes: boolean };
type FailedAnswer = Asked & { message: string; stale: boolean };
/** How wide the plan stays whole along the strokes shown, in points of the sheet: their labels stand in it. */
const LABELS_PT = 24;
const NONE_SPARED: ReadonlySet<string> = new Set();

/**
 * « Réseaux à nommer » in the targeted review's workshop: the panel that asks what some strokes are, and those strokes lit on the
 * plan. While the panel is open and nothing else holds the plan (`active`), the question shown turns the plan to one of its
 * sheets, one that carries what the panel says of it, and brings its strokes into view, once: the member then moves the view as
 * they like. Folded, the plan goes back to
 * the sheet and the view it had. An answer shows as kept only once the server has said so; what a member spared, or what
 * failed, stays with its own entry while they look at others.
 */
export function useReviewQuestions({ jobId, rereadHref, host, pages, pageId, setPageId, views, setViews, setAimed, focusKey, blocked, movedSince }: {
  jobId: string;
  /** Where the plan is read again, for a member who may answer. */
  rereadHref: string | null;
  /** The panel's state, kept by the screen; none on a screen without the panel. `postsHref`: the items of a plan read against
   *  the affaire's list, which take these lengths. `asked`: what the address asked for, the strokes set aside or what is to
   *  name, and the sheet they were counted on, whose first one shows. */
  host: { open: boolean; control: WorkspacePanelControl; postsHref: string | null; asked?: { aside: boolean; sheet: string | null } } | undefined;
  pages: ReadonlyArray<{ id: string; reading: { size_pt: readonly [number, number] | readonly number[] } }>;
  pageId: string | null;
  setPageId: Dispatch<SetStateAction<string | null>>;
  views: TakeoffVectorViews;
  setViews: Dispatch<SetStateAction<TakeoffVectorViews>>;
  setAimed: (aim: WorkshopAim) => void;
  /** The line in focus, brought back when the panel folds on a sheet that had no view of its own. */
  focusKey: string;
  blocked: QuestionsBlocker | null;
  movedSince: (at: number) => boolean;
}) {
  const list = useQuestionList(jobId, Boolean(host));
  const view = list.data;
  const entries = useMemo(() => view ? questionEntries(view) : [], [view]);
  const nameOf = useMemo(() => penNames(entries), [entries]);
  const [chosen, setChosen] = useState<{ id: string; targets: readonly QuestionTarget[] } | "asked" | null>(host?.asked ? "asked" : null);
  // The way back in counts what is to name: folded, the panel forgets that the address asked for strokes set aside.
  if (chosen === "asked" && host?.asked?.aside && !host.open) setChosen(null);
  /** The sheets left out of the answer (« Exclure cette feuille »), entry by entry. */
  const [spared, setSpared] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const [sending, setSending] = useState<Asked | null>(null);
  const [failures, setFailures] = useState<readonly FailedAnswer[]>([]);
  const [kept, setKept] = useState<Asked | null>(null);
  /** The question a tap on the plan left for other strokes, and the entry whose strokes were shown, or told missing. */
  const [left, setLeft] = useState<QuestionEntry | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  /** `tapped`: the entry shown was found by a tap on this very sheet, which stays. */
  const [turns, setTurns] = useState({ answered: 0, aimed: 0, tapped: false });
  const quietUntil = useRef(0);

  // An answer on its way holds the entry it is for, until the next one shows. Of the strokes set aside, the address opens on
  // what the plan says is there already, as the panel lists them.
  const address = chosen === "asked" ? host?.asked : undefined;
  const inAside = (existing: boolean) => entries.filter((candidate) => candidate.kind === "aside" && Boolean(candidate.existing) === existing);
  const wanted = !address ? [] : address.aside ? [...inAside(true), ...inAside(false)] : entries.filter(({ kind }) => kind === "question");
  const entry = sending?.from ?? (chosen === "asked" ? wanted.find(({ targets }) => targets.some(({ page }) => page === address?.sheet)) ?? wanted[0]
    : chosen && (entries.find(({ id }) => id === chosen.id) ?? entryDrawing(entries, chosen.targets)))
    ?? entries.find(({ kind }) => kind === "question") ?? null;
  const open = Boolean(host?.open) && (entries.length > 0 || Boolean(list.error));
  const active = open && blocked === null;
  // An address may ask for questions this takeoff no longer has: the panel is not left open on nothing, unseen.
  const empty = Boolean(host?.open && view && entries.length === 0), close = host?.control.set;
  useEffect(() => { if (empty) close?.(false); }, [close, empty]);

  const strokesOf = active && pageId ? pageId : null;
  const { data: drawn, error: strokesError, mutate: readStrokes } = useSWR(strokesOf ? ["takeoff-question-strokes", jobId, strokesOf] as const : null,
    ([, job, page]) => fetchQuestionStrokes(job, page), { shouldRetryOnError: false, revalidateIfStale: false, revalidateOnReconnect: false });
  const shown = useMemo(() => entry && drawn ? entryStrokes(entry, pageId, drawn.strokes) : null, [drawn, entry, pageId]);
  const lit = active && shown && shown.at.length > 0 ? shown : null;

  // The sheet and the view the member had, given back once the panel folds, unless the line in focus changed meanwhile: the
  // plan turns to its own.
  const before = useRef<{ pageId: string; view: View | undefined; focusKey: string } | null>(null);
  useEffect(() => {
    if (active && pageId && !before.current) before.current = { pageId, view: views.get(pageId), focusKey };
    if (open || !before.current) return;
    const had = before.current;
    before.current = null;
    if (blocked || had.focusKey !== focusKey) return;
    setPageId(had.pageId);
    setViews((current) => {
      const next = new Map(current);
      if (had.view) next.set(had.pageId, had.view);
      else next.delete(had.pageId);
      return next;
    });
    if (!had.view && focusKey) setAimed({ pageId: had.pageId, focusKey });
  }, [active, blocked, focusKey, open, pageId, setAimed, setPageId, setViews, views]);

  // An entry shown turns the plan to the sheet the address asked for, else to the first one its first sign is read on; shown
  // again, or without a sign, it stays on the sheet shown when it is one of its own.
  const reachable = useMemo(() => entry?.targets.filter(({ page }) => pages.some(({ id }) => id === page)) ?? [], [entry, pages]);
  const onSheet = reachable.some(({ page }) => page === pageId), askedSheet = address?.sheet ?? null;
  const turnKey = active && entry && pageId ? `${entry.id}#${turns.aimed}` : null;
  const turned = useRef<{ key: string | null; entry: string | null; to: string | null }>({ key: null, entry: null, to: null });
  useEffect(() => {
    const was = turned.current;
    if (was.key === turnKey) return;
    const again = turns.tapped || was.entry === entry?.id;
    const told = again ? [] : reachable.some(({ page }) => page === askedSheet) ? reachable.filter(({ page }) => page === askedSheet)
      : entry?.kind === "question" ? reachable.filter(({ page }) => entry.evidence[0]?.pages.includes(page)) : [];
    const own = told.length > 0 ? told : reachable, to = turnKey && !own.some(({ page }) => page === pageId) ? own[0]?.page ?? null : null;
    turned.current = { key: turnKey, entry: turnKey && entry ? entry.id : open ? was.entry : null, to };
    if (to) setPageId(to);
  }, [askedSheet, entry, open, pageId, reachable, setPageId, turnKey, turns.tapped]);

  // Its strokes are brought into view once read, unless the member moved the plan meanwhile.
  const aimKey = turnKey && onSheet ? `${turnKey}@${pageId}` : null;
  const asked = useRef<{ key: string | null; at: number; done: boolean }>({ key: null, at: 0, done: false });
  useEffect(() => {
    // On its way to another sheet, nothing is brought on this one.
    if (turned.current.to && turned.current.to !== pageId) return;
    turned.current.to = null;
    if (asked.current.key !== aimKey) asked.current = { key: aimKey, at: performance.now(), done: false };
    if (!aimKey || !pageId || asked.current.done || !lit) return;
    asked.current.done = true;
    const box = strokesBox(lit.at);
    if (box && !movedSince(asked.current.at)) setAimed({ pageId, focusKey: `question:${aimKey}`, box, lit: true });
  }, [aimKey, lit, movedSince, pageId, setAimed]);

  const missing = Boolean(strokesError) && !drawn;
  const strokes: StrokesState = blocked || !entry ? { state: "ready" }
    : reachable.length === 0 ? { state: "missing", what: "all" }
      : missing && onSheet ? { state: "missing", what: "unread", retry: () => void readStrokes() }
        : !onSheet || !drawn ? { state: seen === entry.id && !onSheet ? "ready" : "loading" }
          : !lit ? { state: "missing", what: "all" } : lit.cut ? { state: "missing", what: "some" } : { state: "ready" };
  // An answer waits for the strokes it is about: drawn once, or told missing, they need not be on the sheet shown.
  if (active && entry && strokes.state !== "loading" && seen !== entry.id) setSeen(entry.id);
  const ready = active && entry !== null && seen === entry.id;

  const show = useCallback((next: QuestionEntry | null) => setChosen(next && { id: next.id, targets: next.targets }), []);
  const aim = (tapped = false) => setTurns((value) => ({ ...value, aimed: value.aimed + 1, tapped }));
  const choose = (next: QuestionEntry, from: QuestionEntry | null = null, tapped = false) => {
    if (sending) return;
    show(next);
    setLeft(from);
    aim(tapped);
  };
  /** The failures but those of these strokes: sent again, or answered otherwise. */
  const without = (list: readonly FailedAnswer[], targets: readonly QuestionTarget[]) => list.filter(({ from }) => !entryDrawing([from], targets));
  const reload = async () => {
    if (await list.mutate().catch(() => null)) setFailures((current) => current.filter(({ stale }) => !stale));
  };
  const send = async (sent: Asked) => {
    const { command, from, undoes } = sent;
    if (!view || sending || performance.now() < quietUntil.current) return;
    setSending(sent);
    setFailures((current) => without(current, command.targets));
    try {
      const next = await sendReviewAnswer(jobId, command);
      quietUntil.current = performance.now() + DOUBLE_TAP_MS;
      await list.mutate(next, { revalidate: false });
      const after = entryAfter(view, next, from, command);
      show(after);
      if (after?.kind === "question") setLeft(null);
      setSpared((current) => {
        const rest = new Map(current);
        rest.delete(from.id);
        return rest;
      });
      setKept(undoes ? null : sent);
      setTurns((value) => ({ ...value, answered: value.answered + 1, tapped: false }));
    } catch (error) {
      // Read again, the list may hold another member's answer to these strokes: it is what shows then.
      setChosen({ id: from.id, targets: from.targets });
      const stale = isTakeoffApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
      const message = error instanceof Error ? error.message : "La réponse n’est pas enregistrée.";
      setFailures((current) => [...without(current, command.targets), { ...sent, stale, message }]);
    } finally {
      setSending(null);
    }
  };
  const leftOut = (entry && spared.get(entry.id)) ?? NONE_SPARED;
  const answer = (value: QuestionAnswer | null) => {
    if (!entry || !ready) return;
    const targets = entry.targets.filter(({ page }) => !leftOut.has(page));
    if (targets.length) {
      void send({ command: { answer: value, seen: entry.kind === "answered" ? entry.answer : null, targets }, from: entry, undoes: false });
    }
  };
  // Taken back as it was given, whatever the list holds since.
  const undo = () => {
    if (kept) void send({ command: { answer: kept.command.seen, seen: kept.command.answer, targets: kept.command.targets }, from: kept.from, undoes: true });
  };
  const failureOf = (of: QuestionEntry) => failures.find(({ command }) => entryDrawing([of], command.targets));
  // A failure whose strokes left the list is told all the same.
  const failure = (entry && failureOf(entry)) ?? failures.find(({ command }) => !entryDrawing(entries, command.targets)) ?? null;

  const toDo = view && host ? answersLeft(view, { rereadHref, postsHref: host.postsHref }) : null;
  const bar = view && {
    failure: failure && { message: failure.message, retry: failure.stale ? null : () => void send(failure), reload: failure.stale ? () => void reload() : null },
    back: left && entry && left.id !== entry.id && entries.some(({ id }) => id === left.id) ? { name: nameOf(left.pen), go: () => choose(left) } : null,
    kept: kept && !(entry?.kind === "answered" && entryDrawing([entry], kept.command.targets)) ? { name: nameOf(kept.from.pen), pen: kept.from.pen, command: kept.command } : null,
    several: view.sheets.length > 1, busy: sending !== null, undo,
  };
  const panel: Omit<WorkspacePanelProps, "control"> & { panelKey: string; control: WorkspacePanelControl } | null = host && (entries.length > 0 || list.error) ? {
    panelKey: "questions", title: "Réseaux à nommer", control: host.control, plainHeading: true,
    actions: open ? <>
      {bar ? <AnswersBar head {...bar} /> : null}
      <Button variant="outline" size="sm" className="h-9 pointer-coarse:h-11" onClick={() => host.control.set(false)}>Revenir aux lignes</Button>
    </> : undefined,
    // Folded, it leaves the plan whole: the strip's button opens it again.
    className: `@container${open ? "" : " hidden!"}`, bodyClassName: `${workspaceContent.flush} flex flex-col @xl:grid @xl:grid-rows-[minmax(0,1fr)_auto]`,
    children: <>
      <ReviewQuestionsPanel view={view ?? null} unread={list.error && !view ? { message: list.error instanceof Error ? list.error.message : "",
        busy: list.isValidating, retry: () => void reload() } : null} open={open} entry={entry} nameOf={nameOf} pageId={pageId} spared={leftOut}
        spare={(page) => entry && setSpared((current) => {
          const pages = new Set(current.get(entry.id));
          if (!pages.delete(page)) pages.add(page);
          return new Map(current).set(entry.id, pages);
        })}
        turnTo={blocked ? null : setPageId} locate={blocked ? null : () => aim()} blocked={blocked} strokes={strokes} ready={ready}
        choose={(next) => choose(next)} answer={answer} sending={sending && !sending.undoes ? sending.command : null} busy={sending !== null}
        answered={turns.answered} kept={kept?.command ?? null}
        failed={(of) => failures.length > 0 && Boolean(failureOf(of))} left={toDo} />
      {bar ? <AnswersBar {...bar} /> : null}
    </>,
  } : null;

  return {
    active, panel,
    /** The strokes of the entry shown, over the sheet drawn `size` pixels large. */
    layer: (size: { width: number; height: number }) => {
      if (!lit || !entry) return null;
      const scale = size.width / (pages.find(({ id }) => id === pageId)?.reading.size_pt[0] ?? Infinity);
      return <QuestionStrokesLayer at={lit.at} size={size} colour={penColour(entry.pen) ?? "var(--brand-accent)"} width={Math.max(2, entry.pen.width * scale)}
        clear={Math.max(16, LABELS_PT * scale)} label={`Traits : ${nameOf(entry.pen)}`} />;
    },
    /** A tap on the plan, in sheet points: the entry of the stroke under it, if any, shows. */
    tap: (point: { x: number; y: number }, within: number) => {
      const size = pages.find(({ id }) => id === pageId)?.reading.size_pt;
      const found = pageId && drawn && size ? entryAt(entries, pageId, drawn.strokes, point, { width: size[0], height: size[1] }, within) : null;
      if (found && found.id !== entry?.id) choose(found, entry?.kind === "question" ? entry : left, true);
    },
  };
}
