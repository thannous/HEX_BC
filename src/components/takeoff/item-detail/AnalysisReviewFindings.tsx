"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WorkspacePanel, workspaceContent } from "@/components/workspace";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { ITEM_REVIEW_LIMITS } from "@/lib/takeoff/item-table";
import { fetchUnlistedFinds, sendFindDecision } from "@/lib/takeoff/item-table-client";
import { listMismatchesPlan, type UnlistedFind } from "@/lib/takeoff/unlisted-finds";
import { cn } from "@/lib/utils";
import { FindMeasureDialog, type FindMeasureSelection } from "../item-table/FindMeasureDialog";
import { isTakeoffReadRefusal } from "../useTakeoffRequestActivity";
import { ITEM_DETAIL_WINDOW_ICONS } from "./itemDetailWindowIcons";
import { useReviewFindingsWindow } from "./reviewFindingsWindow";
import { ReviewFindEditor } from "./ReviewFindEditor";
import { ReviewFindReasons, type FindReason } from "./ReviewFindReasons";
import { FindPageHeader, ReviewFindRow } from "./ReviewFindRow";
import { ReviewFindsSummary } from "./ReviewFindsSummary";
import { draftFor, draftProblem, entriesOf, findRows, type AddCommand, type FindDraft, type FindRow, type SessionAdd } from "./reviewFindsModel";

/** An add sent, or to send again: `retry` keeps the very command (same intent) after an answer that never came. */
type Attempt = { indices: number[]; from: "row" | "batch"; command: AddCommand | null; state: "sending" | "retry" | "failed"; error: string };
/**
 * The window's work on one reading of one plan, kept per plan while the review turns to another: the find open, the
 * finds ticked, the editors open for them all (`batch`), their drafts, the reasons asked, the adds of this session and
 * which of their postes were sent to measure.
 */
type Sorting = {
  open: number | null;
  checked: number[];
  batch: boolean;
  drafts: Record<number, FindDraft>;
  attempt: Attempt | null;
  /**
   * Adds whose answer was lost, set aside when anything else took the place of the current attempt (another add, valid
   * or not, sent or refused): each still offered, still its same command, until its own resend resolves it.
   */
  kept: Attempt[];
  ask: { indices: number[]; place: "row" | "footer" } | null;
  adds: SessionAdd[];
  measured: string[];
  measureIntent: { key: string; intent: string } | null;
  /** The intent of each dismissal sent, by find, reason and words: sent again, it is the same request. */
  dismissIntents: Record<string, string>;
  error: string;
  /** What happened meanwhile, said plainly (a find decided by someone else): shown in the footer. */
  note: string;
  status: string;
};
const EMPTY: Sorting = { open: null, checked: [], batch: false, drafts: {}, attempt: null, kept: [], ask: null, adds: [], measured: [],
  measureIntent: null, dismissIntents: {}, error: "", note: "", status: "" };
const LIMIT = ITEM_REVIEW_LIMITS.items;
const postes = (count: number) => count === 1 ? "1 poste" : `${count} postes`;
const addLabel = (count: number) => count > 1 ? `Ajouter ${count} postes au métré` : "Ajouter au métré";
/** A decision's button: as wide as its words, on the next line rather than clipped, 44 px on a coarse pointer. */
const ACTION = "h-auto min-h-9 max-w-full shrink-0 grow whitespace-normal py-2 pointer-coarse:min-h-11";
const sameFinds = (a: number[], b: number[]) => a.length === b.length && a.every((index) => b.includes(index));
const without = <T,>(record: Record<number, T>, gone: ReadonlySet<number>) =>
  Object.fromEntries(Object.entries(record).filter(([index]) => !gone.has(Number(index)))) as Record<number, T>;

const intentOf = (attempt: Attempt | null) => attempt?.command?.intentKey;
/**
 * Applies a change to the window's work without ever dropping an add whose answer was lost: only its own resend (the same
 * intent, then its outcome) ends it. Anything else that takes the attempt's place sets it aside, still offered.
 */
function keepRetry(before: Sorting, change: (sorting: Sorting) => Sorting): Sorting {
  const after = change(before);
  const pending = before.attempt?.state === "retry" ? before.attempt : null;
  const intent = intentOf(pending);
  if (!pending || !intent || intentOf(after.attempt) === intent || after.kept.some((kept) => intentOf(kept) === intent)) return after;
  return { ...after, kept: [...after.kept, pending] };
}

/** The panel itself: a window of the screen that lays it as one (the detail from 64rem), else folded by its own heading. */
function FindingsPanel({ count, footer, children }: { count: ReactNode; footer: ReactNode; children: ReactNode }) {
  const held = useReviewFindingsWindow();
  return (
    <WorkspacePanel title="Autres ouvrages repérés" id={held?.id} icon={held ? ITEM_DETAIL_WINDOW_ICONS.findings : undefined} control={held?.control} count={count} defaultCollapsed
      bodyClassName={workspaceContent.body} footer={footer}>
      {children}
    </WorkspacePanel>
  );
}

/**
 * « Autres ouvrages repérés »: what the reading of this plan noticed outside the affaire's list of postes (a designation,
 * a page, a sentence; no quantity, no position). Clues, never postes: each is added as one or several postes, then
 * measured by a targeted reading once confirmed, or dismissed with a reason, undoable. Nothing enters the list without
 * the estimator's gesture.
 */
export function AnalysisReviewFindings({ projectId, viewerKey, jobId, planKey, children }: {
  projectId: string;
  viewerKey: string;
  /** The analysis's reading the window sorts the ouvrages of; none outside the analysis perimeter, where no window is shown. */
  jobId: string | null;
  planKey: string | null;
  /** The panel, and how many ouvrages are left to sort (what the button of its window counts). */
  children: (findings: ReactNode, count: number) => ReactNode;
}) {
  const router = useRouter();
  // This reading's ouvrages only, sorted out by the server; the key keeps the affaire third, as the list's gestures refresh it.
  const { data, error, isLoading, mutate } = useSWR(
    jobId ? ["unlisted-finds", viewerKey, projectId, jobId, planKey] : null,
    () => fetchUnlistedFinds(projectId, jobId && planKey ? { jobId, planKey } : undefined), { shouldRetryOnError: false },
  );
  const scope = JSON.stringify([viewerKey, projectId, jobId, planKey]);
  const [sortings, setSortings] = useState(() => new Map<string, Sorting>());
  const [deciding, setDeciding] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [selection, setSelection] = useState<(FindMeasureSelection & { scope: string }) | null>(null);
  // The list a draft opened now is judged against: the one read, or the one this window's own add made.
  const [ownRevision, setOwnRevision] = useState<{ key: string; revision: number } | null>(null);
  // One add in flight per affaire (each is judged against the list the previous one made); the focus is per plan.
  const submitting = useRef(new Set<string>());
  const [adding, setAdding] = useState<string | null>(null);
  const toggles = useRef(new Map<string, HTMLButtonElement>());
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const focusNext = useRef<{ scope: string; target: number | "summary" } | null>(null);

  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    if (next.scope !== scope) {
      focusNext.current = null;
      return;
    }
    const target = next.target === "summary" ? summaryHeading.current : toggles.current.get(`${scope}#${next.target}`);
    if (target) {
      focusNext.current = null;
      target.focus();
    }
  });

  const denied = isTakeoffReadRefusal(error);
  const view = denied ? undefined : data;
  const affaireKey = JSON.stringify([viewerKey, projectId]);
  const judged = Math.max(view?.revision ?? 0, ownRevision?.key === affaireKey ? ownRevision.revision : 0);
  const state = sortings.get(scope) ?? EMPTY;
  // A change of the window's work, on the plan it was made for even when the answer comes after the review moved on.
  const patch = (change: (sorting: Sorting) => Sorting, at = scope) =>
    setSortings((current) => new Map(current).set(at, keepRetry(current.get(at) ?? EMPTY, change)));
  const canWrite = Boolean(view?.canWrite);
  const ofThisReading = (entry: { jobId: string; planKey: string }) => entry.jobId === jobId && entry.planKey === planKey;
  const measured = new Set(state.measured);
  const rows = findRows(view?.finds.filter(ofThisReading) ?? [], view?.decisions.filter(ofThisReading) ?? [], state.adds, measured);
  const byIndex = new Map(rows.map((row) => [row.index, row]));
  const todo = rows.filter((row): row is Extract<FindRow, { status: "todo" }> => row.status === "todo");
  const notices = view?.notices.filter((notice) => notice.planKey === planKey) ?? [];
  const planName = rows[0]?.find.planName ?? notices[0]?.planName ?? "";
  const toMeasure = [...new Set(state.adds.flatMap((add) => add.itemIds))].filter((id) => !measured.has(id));
  const measuredNext = Math.min(toMeasure.length, LIMIT);
  const checked = state.checked.filter((index) => byIndex.get(index)?.status === "todo");
  const attempt = state.attempt;
  // An add whose answer was lost, its finds since shown decided: recorded, or decided by someone else. Only sending the
  // kept command again tells (the same intent replays its receipt); meanwhile nothing else waits on it.
  const retryDecided = attempt?.state === "retry" && attempt.indices.every((index) => byIndex.get(index)?.status !== "todo");
  const locking = attempt !== null && attempt.state !== "failed" && !retryDecided;
  const busy = locking || deciding || preparing || adding === affaireKey;
  const draftOf = (find: UnlistedFind) => state.drafts[find.index] ?? draftFor(find, judged);
  const batchPostes = state.batch ? checked.reduce((sum, index) => sum + (state.drafts[index]?.postes.length ?? 1), 0) : 0;

  /** The next find to sort after these, for the focus once they are decided; the summary when none is left. */
  const nextTodo = (decided: number[], at: string) => {
    const after = rows.findIndex((row) => decided.includes(row.index));
    const rest = todo.filter((row) => !decided.includes(row.index));
    return { scope: at, target: (rest.find((row) => rows.indexOf(row) > after) ?? rest[0])?.index ?? "summary" as const };
  };

  function toggle(find: UnlistedFind) {
    patch((sorting) => sorting.open === find.index ? { ...sorting, open: null }
      : { ...sorting, open: find.index, ask: sorting.ask?.place === "row" ? null : sorting.ask,
        drafts: canWrite && !sorting.drafts[find.index] ? { ...sorting.drafts, [find.index]: draftOf(find) } : sorting.drafts });
  }

  function startBatch() {
    if (!canWrite || busy || !checked.length) return;
    patch((sorting) => {
      const drafts = { ...sorting.drafts };
      for (const index of checked) {
        const row = byIndex.get(index);
        if (row && !drafts[index]) drafts[index] = draftOf(row.find);
      }
      return { ...sorting, batch: true, open: null, ask: null, drafts, error: "", attempt: sorting.attempt?.state === "failed" ? null : sorting.attempt };
    });
  }

  async function add(indices: number[], from: Attempt["from"]) {
    const at = scope;
    if (!view || !canWrite || submitting.current.has(affaireKey) || savingTemplate || deciding) return;
    // The kept command goes again only for its own finds (« Reprendre l’ajout », « Réessayer l’ajout »); any other add is
    // its own gesture, the pending retry left in place.
    const keptRetry = state.kept.find((kept) => sameFinds(kept.indices, indices)) ?? null;
    const retry = keptRetry ?? (attempt?.state === "retry" && sameFinds(attempt.indices, indices) ? attempt : null);
    let command = retry?.command ?? null;
    const sentFor = retry?.indices ?? indices;
    if (!command) {
      const works = indices.flatMap((index) => {
        const row = byIndex.get(index);
        return row?.status === "todo" ? [{ find: row.find, draft: draftOf(row.find) }] : [];
      });
      if (!works.length) return;
      const entries = works.flatMap(({ find, draft }) => entriesOf(find, draft));
      const problem = works.map(({ draft }) => draftProblem(draft)).find(Boolean)
        ?? (entries.length > LIMIT ? `Limite de ${LIMIT.toLocaleString("fr-FR")} postes par ajout. Retirez des postes ou réduisez la sélection.` : null);
      if (problem) {
        patch((sorting) => ({ ...sorting, attempt: { indices, from, command: null, state: "failed", error: problem } }), at);
        return;
      }
      // The oldest list any of these drafts was judged against: a change since then comes back as a conflict.
      command = { kind: "add", intentKey: crypto.randomUUID(), expectedRevision: Math.min(...works.map(({ draft }) => draft.revision)), entries };
    }
    const sent = command;
    const replayOfDecided = retry !== null && retry.indices.every((index) => byIndex.get(index)?.status !== "todo");
    const lock = affaireKey;
    submitting.current.add(lock);
    setAdding(lock);
    patch((sorting) => ({ ...sorting, note: "", kept: sorting.kept.filter((kept) => kept !== keptRetry), attempt: { indices: sentFor, from: retry?.from ?? from, command: sent, state: "sending", error: "" } }), at);
    try {
      const receipt = await sendFindDecision(projectId, sent);
      const counts: Record<number, number> = {};
      for (const entry of sent.entries) counts[entry.index] = (counts[entry.index] ?? 0) + 1;
      const done = new Set(Object.keys(counts).map(Number));
      focusNext.current = nextTodo([...done], at);
      // The list moved on by this add alone: the drafts judged against it still are, on every plan of the affaire.
      setOwnRevision((current) => ({ key: affaireKey,
        revision: Math.max(sent.expectedRevision + 1, current?.key === affaireKey ? current.revision : 0) }));
      setSortings((current) => new Map([...current].map(([key, sorting]) => {
        const [viewer, project] = JSON.parse(key) as string[];
        if (JSON.stringify([viewer, project]) !== affaireKey) return [key, sorting];
        return [key, { ...sorting, drafts: Object.fromEntries(Object.entries(sorting.drafts).map(([index, draft]) =>
          [index, draft.revision === sent.expectedRevision ? { ...draft, revision: sent.expectedRevision + 1 } : draft])) }];
      })));
      patch((sorting) => ({
        ...sorting, attempt: null, batch: false, open: sorting.open !== null && done.has(sorting.open) ? null : sorting.open,
        checked: sorting.checked.filter((index) => !done.has(index)), drafts: without(sorting.drafts, done),
        adds: [...sorting.adds, { intent: sent.intentKey, counts, itemIds: receipt.itemIds }],
        status: `${postes(receipt.itemIds.length)} ajouté${receipt.itemIds.length > 1 ? "s" : ""} au métré, pas encore mesuré${receipt.itemIds.length > 1 ? "s" : ""}.`,
      }), at);
      router.refresh();
      void mutate().catch(() => undefined);
    } catch (cause) {
      const status = isTakeoffApiError(cause) ? cause.status : 0;
      if (status === 409 && replayOfDecided) {
        // Not this add's: someone else decided these finds first. Nothing was added.
        const done = new Set(sentFor);
        void mutate().catch(() => undefined);
        patch((sorting) => ({ ...sorting, attempt: null, batch: false, drafts: without(sorting.drafts, done),
          checked: sorting.checked.filter((index) => !done.has(index)),
          note: sentFor.length > 1 ? "Ces ouvrages ont été décidés entre-temps : rien n’a été ajouté."
            : "Cet ouvrage a été décidé entre-temps : rien n’a été ajouté." }), at);
      } else if (status === 409) {
        const current = await mutate().catch(() => undefined);
        const error = current ? "La liste a changé. Vérifiez les ouvrages encore à trier, puis ajoutez de nouveau."
          : "La liste a changé. Actualisez la revue.";
        // Told the list changed, the person reviews these drafts: pressing again sends them against the list read now.
        patch((sorting) => ({ ...sorting, attempt: { indices: sentFor, from, command: null, state: "failed", error },
          drafts: current ? Object.fromEntries(Object.entries(sorting.drafts).map(([index, draft]) =>
            [index, sentFor.includes(Number(index)) ? { ...draft, revision: current.revision } : draft])) : sorting.drafts }), at);
      } else {
        const error = userErrorMessage(cause, "Impossible d’ajouter les postes.");
        const retryable = status < 400 || status === 408 || status >= 500;
        patch((sorting) => ({ ...sorting, attempt: { indices: sentFor, from: retry?.from ?? from, command: retryable ? sent : null,
          state: retryable ? "retry" : "failed", error } }), at);
      }
    } finally {
      submitting.current.delete(lock);
      setAdding((current) => current === lock ? null : current);
    }
  }

  async function dismiss(indices: number[], reason: FindReason, detail?: string) {
    const at = scope;
    if (!canWrite || busy) return;
    setDeciding(true);
    const sent: { index: number; designation: string; message: string }[] = [];
    const works = indices.flatMap((index) => { const row = byIndex.get(index); return row?.status === "todo" ? [row.find] : []; });
    // The same dismissal sent again is the same request: the server replays its intent.
    const keyOf = (find: UnlistedFind) => JSON.stringify([find.index, reason, detail ?? ""]);
    const intents = Object.fromEntries(works.map((find) => [keyOf(find), state.dismissIntents[keyOf(find)] ?? crypto.randomUUID()]));
    patch((sorting) => ({ ...sorting, dismissIntents: { ...sorting.dismissIntents, ...intents } }), at);
    for (const find of works) {
      try {
        await sendFindDecision(projectId, { kind: "dismiss", jobId: find.jobId, index: find.index, intentKey: intents[keyOf(find)], reason,
          ...(reason === "other" && detail ? { detail } : {}) });
      } catch (cause) {
        sent.push({ index: find.index, designation: find.designation, message: userErrorMessage(cause, "Impossible d’écarter l’ouvrage.") });
      }
    }
    const fresh = await mutate().catch(() => undefined);
    // Read back from the list: dismissed if it shows a dismissal (this one recorded after all, or a colleague's), still to
    // sort if it lists it, otherwise decided meanwhile (added by someone else).
    const fate = (find: UnlistedFind) => {
      const failure = sent.find(({ index }) => index === find.index);
      if (!fresh) return failure ? "failed" : "dismissed";
      if (fresh.decisions.some((decision) => decision.jobId === jobId && decision.index === find.index && !decision.itemId)) return "dismissed";
      return fresh.finds.some((entry) => entry.jobId === jobId && entry.index === find.index) ? failure ? "failed" : "dismissed" : "elsewhere";
    };
    const failures = sent.filter(({ index }) => works.some((find) => find.index === index && fate(find) === "failed"));
    const failed = new Set(failures.map(({ index }) => index));
    const dismissed = works.filter((find) => fate(find) === "dismissed").map((find) => find.index);
    const elsewhere = works.filter((find) => fate(find) === "elsewhere");
    const settled = [...dismissed, ...elsewhere.map((find) => find.index)];
    if (settled.length) focusNext.current = nextTodo(settled, at);
    setDeciding(false);
    const error = !failures.length ? "" : works.length === 1 ? failures[0].message
      : `${dismissed.length} ouvrage${dismissed.length > 1 ? "s" : ""} écarté${dismissed.length > 1 ? "s" : ""} sur ${works.length}. `
        + `Pas encore écarté${failures.length > 1 ? "s" : ""} : ${failures.map((failure) => `« ${failure.designation} » (${failure.message})`).join(", ")}.`;
    patch((sorting) => ({
      ...sorting, error,
      note: elsewhere.length ? `Décidé entre-temps, non écarté : ${elsewhere.map((find) => `« ${find.designation} »`).join(", ")}.` : "",
      dismissIntents: Object.fromEntries(Object.entries(sorting.dismissIntents)
        .filter(([key]) => !settled.includes((JSON.parse(key) as [number])[0]))),
      ask: failures.length && sorting.ask ? { ...sorting.ask, indices: [...failed] } : null,
      checked: sorting.checked.filter((index) => !settled.includes(index)),
      open: sorting.open !== null && settled.includes(sorting.open) ? null : sorting.open,
      status: dismissed.length ? dismissed.length === 1 ? "Ouvrage écarté." : `${dismissed.length} ouvrages écartés.` : "",
    }), at);
  }

  async function undo(decisionId: string) {
    const at = scope;
    if (!canWrite || busy) return;
    setDeciding(true);
    try {
      await sendFindDecision(projectId, { kind: "undo", decisionId });
      await mutate().catch(() => undefined);
      // A dismissal undone is over: the same gesture later is a new request, not a replay of the undone one.
      const index = view?.decisions.find((decision) => decision.id === decisionId)?.index;
      patch((sorting) => ({ ...sorting, error: "", status: "Mise à l’écart annulée.",
        // Back in the list as it was read: folded, no reason asked.
        open: sorting.open === index ? null : sorting.open, ask: sorting.ask?.indices.includes(index ?? -1) ? null : sorting.ask,
        dismissIntents: Object.fromEntries(Object.entries(sorting.dismissIntents)
          .filter(([key]) => (JSON.parse(key) as [number])[0] !== index)) }), at);
    } catch (cause) {
      patch((sorting) => ({ ...sorting, error: userErrorMessage(cause, "Impossible d’annuler la mise à l’écart.") }), at);
    } finally {
      setDeciding(false);
    }
  }

  async function measure() {
    const at = scope;
    const items = toMeasure.slice(0, LIMIT);
    if (!canWrite || !items.length || busy || !planKey) return;
    setPreparing(true);
    patch((sorting) => ({ ...sorting, error: "" }), at);
    try {
      const current = await mutate();
      if (!current?.canWrite || !current.revisionId) throw new Error("Impossible de relire la liste des postes.");
      const key = items.join(",");
      // Opened again for the same postes, the measure is the same request.
      const intent = state.measureIntent?.key === key ? state.measureIntent.intent : crypto.randomUUID();
      patch((sorting) => ({ ...sorting, measureIntent: { key, intent } }), at);
      setSelection({ scope: at, plan: planKey, name: planName, items, intent, revisionId: current.revisionId });
    } catch (cause) {
      patch((sorting) => ({ ...sorting, error: userErrorMessage(cause, "Impossible de préparer la mesure.") }), at);
    } finally {
      setPreparing(false);
    }
  }

  const addButtonLabel = (count: number, from: Attempt["from"], indices: number[]) => {
    const mine = attempt && attempt.from === from && attempt.indices.some((index) => indices.includes(index)) ? attempt : null;
    return mine?.state === "sending" ? "Ajout en cours…" : mine?.state === "retry" ? "Réessayer l’ajout" : addLabel(count);
  };
  const retryNote = <p className="text-sm">L’ajout reste à confirmer. Réessayez pour renvoyer la même demande.</p>;

  function rowActions(find: UnlistedFind, draft: FindDraft) {
    const mine = attempt?.from === "row" && attempt.indices.includes(find.index) ? attempt : null;
    if (state.ask?.place === "row" && state.ask.indices.includes(find.index)) {
      return <ReviewFindReasons count={1} busy={busy} onDismiss={(reason, detail) => void dismiss([find.index], reason, detail)}
        onCancel={() => patch((sorting) => ({ ...sorting, ask: null }))} />;
    }
    return <>
      {mine?.error ? <Alert variant="danger">{mine.error}</Alert> : null}
      {mine?.state === "retry" ? retryNote : null}
      <div className="flex min-w-0 flex-col gap-2">
        <Button type="button" className={cn(ACTION, "w-full")} disabled={(busy && mine?.state !== "retry") || savingTemplate || (locking && !mine)}
          onClick={() => void add([find.index], "row")}>{addButtonLabel(draft.postes.length, "row", [find.index])}</Button>
        <Button type="button" variant="outline" className={cn(ACTION, "w-full")} disabled={busy}
          onClick={() => patch((sorting) => ({ ...sorting, ask: { indices: [find.index], place: "row" }, error: "" }))}>Écarter…</Button>
      </div>
    </>;
  }

  function footer(): ReactNode {
    const notes = <>
      {state.error ? <Alert variant="danger">{state.error}</Alert> : null}
      {state.note ? <p role="status" className="text-xs">{state.note}</p> : null}
    </>;
    if (!canWrite) return state.error ? notes : null;
    const batchAttempt = attempt?.from === "batch" ? attempt : null;
    // A retry whose editors are folded away stays reachable here, whatever the list shows meanwhile. One whose finds are
    // shown decided waits beside the rest: only sending it again tells whose they are.
    const waiting = [...state.kept, ...(attempt?.state === "retry" && retryDecided ? [attempt] : [])];
    const hiddenRetry = attempt?.state === "retry" && !retryDecided && (attempt.from === "batch" ? !state.batch
      : state.open === null || !attempt.indices.includes(state.open)) ? attempt : null;
    const offered = waiting.length ? waiting.map((kept) => <div key={intentOf(kept)} className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="min-w-0 grow text-xs">L’ajout reste à confirmer.</span>
      <Button type="button" variant="outline" className={ACTION} disabled={adding === affaireKey || deciding}
        onClick={() => void add(kept.indices, kept.from)}>Reprendre l’ajout</Button>
    </div>) : null;
    let actions: ReactNode = null;
    if (hiddenRetry) {
      actions = <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 grow text-xs">L’ajout reste à confirmer.</span>
        <Button type="button" variant="outline" className={ACTION}
          disabled={adding === affaireKey || deciding}
          onClick={() => patch((sorting) => hiddenRetry.from === "batch"
            ? { ...sorting, batch: true, checked: hiddenRetry.indices, open: null }
            : { ...sorting, open: hiddenRetry.indices[0] })}>Reprendre l’ajout</Button>
      </div>;
    } else if (state.batch) {
      actions = <>
        {batchAttempt?.error ? <Alert variant="danger">{batchAttempt.error}</Alert> : null}
        {batchAttempt?.state === "retry" ? retryNote : null}
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button type="button" variant="outline" className={ACTION} disabled={batchAttempt?.state === "sending" || savingTemplate}
            onClick={() => patch((sorting) => ({ ...sorting, batch: false }))}>{batchAttempt?.state === "retry" ? "Fermer" : "Annuler"}</Button>
          <Button type="button" className={ACTION}
            disabled={deciding || preparing || savingTemplate || batchAttempt?.state === "sending" || (locking && !batchAttempt)}
            onClick={() => void add(checked, "batch")}>
            {batchAttempt?.state === "sending" ? "Ajout en cours…" : batchAttempt?.state === "retry" ? "Réessayer l’ajout"
              : `Ajouter ${postes(batchPostes)} au métré`}
          </Button>
        </div>
      </>;
    } else if (state.ask?.place === "footer") {
      actions = <ReviewFindReasons count={state.ask.indices.length} busy={busy}
        onDismiss={(reason, detail) => void dismiss(state.ask?.indices ?? [], reason, detail)}
        onCancel={() => patch((sorting) => ({ ...sorting, ask: null }))} />;
    } else if (checked.length > 0) {
      actions = <>
        {checked.length >= LIMIT && todo.length > checked.length
          ? <p role="status" className="text-xs text-muted-foreground">Limite de {LIMIT.toLocaleString("fr-FR")} ouvrages par ajout.</p> : null}
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button type="button" variant="outline" className={ACTION} disabled={busy}
            onClick={() => patch((sorting) => ({ ...sorting, ask: { indices: checked, place: "footer" }, error: "" }))}>Écarter ({checked.length})…</Button>
          <Button type="button" className={ACTION} disabled={busy} onClick={startBatch}>
            Ajouter au métré ({checked.length})
          </Button>
        </div>
      </>;
    } else if (toMeasure.length > 0 && todo.length > 0) {
      actions = <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 grow text-xs text-muted-foreground">
          {toMeasure.length > 1 ? `${toMeasure.length} postes ajoutés, pas encore mesurés` : "1 poste ajouté, pas encore mesuré"}
        </span>
        <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void measure()}>
          {preparing ? "Préparation…" : `Mesurer (${measuredNext})`}
        </Button>
      </div>;
    }
    if (!actions && !offered && !state.error && !state.note) return null;
    return <div className="flex min-w-0 flex-col gap-2 p-2">{notes}{offered}{actions}</div>;
  }

  const pages = new Map<number, FindRow[]>();
  for (const row of rows) pages.set(row.find.page, [...(pages.get(row.find.page) ?? []), row]);

  const shown = Boolean(jobId) && (isLoading || error || rows.length > 0 || attempt !== null);
  const findings = shown ? (
    // Folded at first: the items to decide come first; the count says there is more to look at.
    // The count is a number beside the title (it never pushes it out of a narrow window); it is said « N à trier ».
    <FindingsPanel count={todo.length > 0 ? <><span aria-hidden="true">{todo.length}</span><span className="sr-only">{todo.length} à trier</span></>
      : rows.length > 0 ? "trié" : undefined} footer={footer()}>
      {isLoading ? <p role="status" className="text-xs text-muted-foreground">Chargement des autres ouvrages repérés…</p> : null}
      {error ? <Alert variant="danger">
        Impossible de lire les autres ouvrages repérés. <Button type="button" size="xs" variant="outline" onClick={() => void mutate()}>Réessayer</Button>
      </Alert> : null}
      {notices.filter(listMismatchesPlan).map((notice) => (
        <Alert key={`mismatch-${notice.planKey}`} variant="warning">
          <p className="font-semibold">Liste peut-être inadaptée à ce plan</p>
          <p className="text-foreground-secondary">
            {notice.missing} postes sur {notice.total} non trouvés sur {notice.planName}.{" "}
            <a className="underline underline-offset-2" href={`/dashboard/affaires/${projectId}/takeoff?postes=liste`}>Voir la liste des postes</a>
          </p>
        </Alert>
      ))}
      {notices.some((notice) => notice.truncated)
        ? <p className="text-sm text-warning">La lecture a vu davantage d’ouvrages que ceux affichés ici.</p> : null}
      {rows.length > 0 && todo.length === 0 ? (
        <ReviewFindsSummary planName={planName} rows={rows} toMeasure={measuredNext} canWrite={canWrite} busy={busy} headingRef={summaryHeading}
          onMeasure={() => void measure()} onUndo={(decisionId) => void undo(decisionId)} />
      ) : null}
      {todo.length > 0 ? <>
        <p className="text-sm text-muted-foreground">
          Vus sur ce plan, hors de la liste des postes. Sans quantité : rien n’est ajouté sans vous.
        </p>
        {[...pages.values()].map((group) => (
          <section key={group[0].find.page} aria-label={`Page ${group[0].find.page}`} className="flex min-w-0 flex-col gap-1">
            <FindPageHeader find={group[0].find} count={group.length} />
            <ul className="m-0 flex list-none flex-col p-0">
              {group.map((row) => {
                const inBatch = state.batch && checked.includes(row.index);
                const open = state.batch ? inBatch : state.open === row.index;
                const draft = row.status === "todo" && canWrite ? state.drafts[row.index] : undefined;
                const lockedHere = locking && attempt.indices.includes(row.index);
                return (
                  <ReviewFindRow key={row.index} row={row} open={open} busy={busy}
                    onToggle={() => toggle(row.find)} toggleHeld={state.batch}
                    toggleRef={(button) => {
                      if (button) toggles.current.set(`${scope}#${row.index}`, button);
                      else toggles.current.delete(`${scope}#${row.index}`);
                    }}
                    tick={canWrite ? { checked: checked.includes(row.index),
                      disabled: busy || state.batch || (checked.length >= LIMIT && !checked.includes(row.index)),
                      onChange: (tick) => patch((sorting) => ({ ...sorting, ask: sorting.ask?.place === "footer" ? null : sorting.ask,
                        checked: tick ? [...sorting.checked, row.index] : sorting.checked.filter((index) => index !== row.index) })) } : null}
                    onUndo={canWrite && row.status === "dismissed" ? () => void undo(row.decision.id) : undefined}>
                    {draft && row.status === "todo" ? <>
                      <ReviewFindEditor find={row.find} draft={draft} sections={view?.sections ?? []} viewerKey={viewerKey}
                        locked={lockedHere} room={LIMIT - (state.batch ? batchPostes : draft.postes.length)}
                        onSavingTemplate={setSavingTemplate}
                        onChange={(next) => patch((sorting) => ({ ...sorting, drafts: { ...sorting.drafts, [row.index]: next },
                          attempt: sorting.attempt?.state === "failed" ? null : sorting.attempt }))} />
                      {state.batch ? null : rowActions(row.find, draft)}
                    </> : null}
                  </ReviewFindRow>
                );
              })}
            </ul>
          </section>
        ))}
      </> : null}
      <p role="status" className="sr-only">{state.status}</p>
    </FindingsPanel>
  ) : null;

  return <>
    {children(findings, todo.length)}
    {selection?.scope === scope && canWrite ? (
      <FindMeasureDialog key={selection.intent} projectId={projectId} selection={selection} onClose={() => setSelection(null)}
        onSent={() => {
          const sent = selection;
          patch((sorting) => ({ ...sorting, measured: [...sorting.measured, ...sent.items], measureIntent: null, status: "Mesure demandée." }), sent.scope);
          setSelection(null);
        }} />
    ) : null}
  </>;
}
