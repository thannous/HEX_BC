"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountSymbolCandidate, CountSymbolEvidence } from "@/components/takeoff/count-marks/CountSymbolCandidate";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountSymbolVerifyPage, sameSymbolPage, searchedSymbolPage, useCountSymbolSearch, type SymbolReviewPlace } from "@/components/takeoff/count-marks/CountSymbolSearch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { COUNT_MARKS_EDIT_LIMIT } from "@/lib/takeoff/count-marks-contracts";
import {
  canRemoveRecordedCountMark, countMarksListKey, symbolReviewOrder, symbolSearchProposal, type CountMarkPoint, type CountMarkShown,
} from "@/lib/takeoff/count-marks-view";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { boxContains } from "@/lib/takeoff/vectors/geometry";

const reviewSheets = (search: NonNullable<ReturnType<typeof useCountSymbolSearch>>) =>
  search.result?.report.plans.flatMap((plan) => plan.pages.filter(searchedSymbolPage)
    .map(({ page }) => ({ plan, page, answerId: plan.answerId }))) ?? [];

function readerKey(event: KeyboardEvent<HTMLElement>) {
  return !event.defaultPrevented && !event.repeat && !event.nativeEvent.isComposing && event.target instanceof Node
    && event.currentTarget.contains(event.target) && !isItemDetailFieldTarget(event.target);
}

/**
 * The last decision of the guided review undone (its retain or removal of a candidate), the review taken back to it: null
 * when there is none to undo now. Reached by Ctrl+Z / ⌘Z in the review and by « Annuler la dernière décision ».
 */
function useUndoLastDecision(): (() => boolean) | null {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const review = useCountSymbolReviewQueue();
  if (!review?.queue || !marks?.panel.open || !marks.canEdit || marks.saving || marks.dialog || marks.question || marks.refusedQuestion
    || marks.mode.kind !== "idle" || marks.pointingBlocked || !search?.current || search.previousSearch || search.checkingScope
    || search.result?.stale !== false || search.busy || search.selecting) return null;
  const entry = marks.draft?.entries.at(-1);
  if (!entry?.markId || !entry.symbolCandidate || (entry.from !== "proposed" && entry.from !== "to_attribute")
    || (entry.gesture.op !== "retain" && entry.gesture.op !== "remove")) return null;
  const sheet = reviewSheets(search).find(({ answerId, page }) => answerId === search.current?.answerId && page === entry.page);
  if (!sheet) return null;
  const queue = review.queue;
  const markId = entry.markId;
  return () => {
    if (!marks.withoutEntry(entry.id)) return false;
    review.setQueue([sheet, ...queue.filter((remaining) => !sameSymbolPage(sheet, remaining))], markId);
    if (!sameSymbolPage(search.current, sheet)) search.openPage(sheet.plan, sheet.page);
    return true;
  };
}

/** Keep the shortcut inside the active review and its plan, including the final status before the review is closed. */
export function CountSymbolReviewReader({ children, className }: { children: ReactNode; className: string }) {
  const undo = useUndoLastDecision();
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!readerKey(event) || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "z") return;
    if (!undo || !event.currentTarget.querySelector("[data-count-symbol-review]")) return;
    if (undo()) event.preventDefault();
  }
  return <div className={className} onKeyDown={onKeyDown}>{children}</div>;
}

const isCandidate = (mark: CountMarkShown) => (mark.state === "proposed" || mark.state === "to_attribute") && symbolSearchProposal(mark.mark);

export function CountSymbolReview({ enabled }: { enabled: boolean }) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const review = useCountSymbolReviewQueue();
  const undo = useUndoLastDecision();
  const queue = review?.queue;
  const setQueue = review?.setQueue;
  const focusedQueue = useRef<typeof queue>(null);
  const positioned = useRef<{ id: string; centre: (point: CountMarkPoint) => void; placed: string } | null>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const retain = useRef<HTMLButtonElement>(null);
  const sheet = queue?.[0];
  const openPage = search?.openPage;
  const onSheet = !!sheet && sameSymbolPage(search?.current ?? null, sheet);
  const currentSearch = search?.result?.stale === false && !search.previousSearch;
  const painted = marks?.planFrame?.painted && marks.planFrame.drawing?.answerId === sheet?.answerId;
  const ready = enabled && onSheet && currentSearch && !search.checkingScope && painted && marks?.canEdit
    && !marks.pointingBlocked && !marks.saving && !search.busy && !search.selecting && marks.mode.kind === "idle";
  const preferredMarkId = review?.preferredMarkId;
  const preferred = ready && preferredMarkId ? marks.shown.find((mark) => mark.markId === preferredMarkId) : undefined;
  const moreForPreferred = ready && preferredMarkId && !preferred && marks.loaded?.nextAfter;
  // The copies without doubt first, then the questions, the most probable first.
  const candidate = ready && !moreForPreferred ? (preferred && isCandidate(preferred) ? preferred
    : symbolReviewOrder(marks.shown.filter(isCandidate))[0]) : undefined;
  const proposal = symbolSearchProposal(candidate?.mark);
  const id = candidate?.markId;
  const atEditLimit = (marks?.draft?.entries.length ?? 0) >= COUNT_MARKS_EDIT_LIMIT;
  const cannotDecide = !id || atEditLimit || !!marks?.question || !!marks?.dialog;
  const next = queue?.[1];
  const saveBeforeNext = !!next && sheet?.answerId !== next.answerId && !!marks?.draft?.entries.length;
  const select = marks?.select;
  const centre = marks?.planFrame?.centre;
  // The candidate is centred again when the plan is laid anew (the frame resized as the controls of a newly drawn sheet
  // replace their loading state, a panel moved) or zoomed: the review's own zoom, which the plan shares.
  const placed = `${marks?.planFrame?.placement ?? ""}@${review?.zoom ?? ""}`;
  // Read when the candidate would be centred, from the view as it is then: « Ajuster » gives the review its zoom in the
  // same update as the fitted view, before the scope hears anything of the frame.
  const fittedByUser = marks?.planFrame?.fittedByUser;
  const canAdvance = ready && !id && !marks.loaded?.nextAfter && !marks.question && !marks.dialog && !saveBeforeNext;
  useEffect(() => {
    if (!sheet) {
      positioned.current = null;
      return;
    }
    // The same candidate is temporarily absent while the selected zoom is rendered.
    if (!id || !proposal || !centre) return;
    const returning = id === preferredMarkId && focusedQueue.current !== queue;
    const prior = positioned.current;
    if (!returning && prior?.id === id && prior.centre === centre && prior.placed === placed) return;
    positioned.current = { id, centre, placed };
    if (!returning && prior?.id === id && fittedByUser?.()) return;
    if (returning || prior?.id !== id) select?.(id, { centre: false, announce: false });
    // The plan frame can resize when the controls for a newly drawn sheet replace their loading state.
    centre(proposal);
    if (returning || document.activeElement === document.body) retain.current?.focus({ preventScroll: true });
    if (returning) focusedQueue.current = queue;
  }, [centre, fittedByUser, id, placed, preferredMarkId, proposal, queue, select, sheet]);
  useEffect(() => {
    if (!canAdvance || !queue) return;
    if (next) openPage?.(next.plan, next.page);
    else if (document.activeElement === document.body || actions.current?.contains(document.activeElement)) {
      launch.current?.focus({ preventScroll: true });
    }
    setQueue?.(queue.slice(1));
  }, [canAdvance, next, openPage, queue, setQueue]);

  function start() {
    if (!search?.result || !marks?.canEdit || !currentSearch || search.checkingScope || search.busy) return;
    const sheets = reviewSheets(search);
    const index = sheets.findIndex((entry) => sameSymbolPage(search.current, entry));
    const ordered = index > 0 ? [...sheets.slice(index), ...sheets.slice(0, index)] : sheets;
    setQueue?.(ordered);
    if (ordered[0] && index < 0) search.openPage(ordered[0].plan, ordered[0].page);
  }

  if (!enabled || !review || !search?.result || !marks || (!queue && !marks.canEdit)) return null;
  function onCandidateKey(event: KeyboardEvent<HTMLElement>) {
    if (!marks || cannotDecide || !readerKey(event)) return;
    const action = countMarksListKey({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, false);
    if (action?.kind !== "retain" && action?.kind !== "remove") return;
    event.preventDefault();
    if (action.kind === "retain") marks.decide("retain", id);
    else marks.openDialog("remove", id);
  }
  // One button, wherever the review stands: under the candidate's gestures while a sheet is reviewed, and still there once
  // the review is over (the last decision of the last sheet can be undone by the pointer as by Ctrl+Z / ⌘Z).
  const undoButton = undo ? (
    <Button size="xs" variant="ghost" onClick={() => { undo(); }}>
      Annuler la dernière décision<kbd aria-hidden="true" className="font-mono text-micro font-normal opacity-70">Ctrl+Z</kbd>
    </Button>
  ) : null;
  return (
    <section className="shrink-0 space-y-1 border-b border-border bg-surface px-4 py-2" aria-label="Revue guidée des symboles" data-count-symbol-review onKeyDown={onCandidateKey}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Button ref={launch} size="xs" variant="outline" disabled={!queue && (!currentSearch || search.checkingScope || search.busy)}
          onClick={queue ? () => review.setQueue(null) : start}>{queue ? "Quitter la revue guidée" : "Revoir les candidats"}</Button>
        <p role="status" className="text-xs font-medium" data-testid="symbol-review-current" data-mark={id}>
          {sheet ? (id ? `${sheet.plan.planName} · page ${sheet.page} · repère ${marks.shown.findIndex((mark) => mark.markId === id) + 1}`
            : `Page ${sheet.page}`) : queue ? "Revue des candidats terminée" : ""}
        </p>
      </div>
      {sheet ? (
        <div ref={actions} className="flex flex-wrap items-center gap-2">
          <div className="flex min-h-[6.5rem] w-[8.5rem] shrink-0 items-center">
            {id && proposal ? <CountSymbolCandidate markId={id} proposal={proposal} name="candidat en cours" large /> : null}
          </div>
          <div className="flex flex-col items-start gap-1">
            <Button ref={retain} size="xs" variant="outline" aria-disabled={cannotDecide} onClick={() => {
              if (!cannotDecide) marks.decide("retain", id);
            }}>Retenir ce candidat</Button>
            <Button size="xs" variant="outline" aria-disabled={cannotDecide} onClick={() => {
              if (!cannotDecide) marks.openDialog("remove", id);
            }}>Retirer ce candidat</Button>
            {undoButton}
          </div>
          {proposal ? <CountSymbolEvidence proposal={proposal} /> : null}
          {onSheet && !id ? <CountSymbolVerifyPage /> : null}
          {saveBeforeNext && !id ? <p className="text-xs">Enregistrez les décisions pour passer au plan suivant.</p>
            : atEditLimit ? <p className="text-xs">Enregistrez les décisions pour poursuivre la revue.</p> : null}
          {ready && !id && marks.loaded?.nextAfter ? (
            <Button size="xs" variant="outline" onClick={marks.loadMore}>Charger les autres candidats</Button>
          ) : null}
          {!onSheet ? <Button size="xs" variant="ghost" onClick={() => openPage?.(sheet.plan, sheet.page)}>Revenir à la page {sheet.page}</Button> : null}
          {onSheet && !search.checkingScope && (!currentSearch || !marks.canEdit || marks.pointingBlocked) ? (
            <p className="text-xs">La revue ne peut pas continuer sur cette feuille.</p>
          ) : null}
        </div>
      ) : undoButton}
    </section>
  );
}

export function CountSymbolLegendReview({ returnFocus }: { returnFocus: RefObject<HTMLHeadingElement | null> }) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const [selection, setSelection] = useState<(SymbolReviewPlace & { ids: string[] }) | null>(null);
  const source = search?.source;
  const areas = source ? search.selection.exclusions.filter((area) => sameSymbolPage(source, area)) : [];
  const reportedSheet = search?.result?.report.plans.find(({ answerId }) => answerId === source?.answerId)
    ?.pages.find(({ page }) => page === source?.page);
  const currentSheet = !search?.previousSearch && (!search?.result || search.result.stale === false)
    && (!reportedSheet || searchedSymbolPage(reportedSheet) || reportedSheet.status === "limit" || reportedSheet.status === "unreadable");
  const editable = !!(marks?.canEdit && source && currentSheet && !search.checkingScope && sameSymbolPage(search.current, source)
    && marks.planFrame?.painted && marks.planFrame.drawing?.answerId === source.answerId && !marks.pointingBlocked);
  const affected = editable && !search.selecting ? marks.shown.filter((mark) =>
    mark.mark && canRemoveRecordedCountMark(mark.state) && areas.some(({ box }) => boxContains(box, mark))) : [];
  const canRemove = !!(selection && sameSymbolPage(source ?? null, selection) && !marks?.saving && !marks?.reloading
    && !marks?.readFailed && !marks?.loaded?.nextAfter && affected.length === selection.ids.length
    && affected.every(({ markId }) => selection.ids.includes(markId)));
  if (!marks || !source || !editable || (!affected.length && !selection && !(areas.length && marks.loaded?.nextAfter))) return null;
  const describe = (count: number) => count === 1 ? "1 repère dans une zone de légende" : `${count} repères dans les zones de légende`;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-warning-light px-4 py-2 text-xs">
      <p role="status">{affected.length ? describe(affected.length) : "Zone de légende tracée"}</p>
      {marks.loaded?.nextAfter ? (
        <Button size="xs" variant="outline" disabled={marks.reloading} onClick={marks.loadMore}>Charger les repères restants de la feuille</Button>
      ) : affected.length ? (
        <AlertDialog open={selection !== null} onOpenChange={(open) => {
          setSelection(open ? { ...source, ids: affected.map(({ markId }) => markId) } : null);
        }}>
          <AlertDialogTrigger render={<Button size="xs" variant="outline" disabled={marks.saving || marks.reloading || marks.readFailed} />}>
            Écarter les repères de la légende
          </AlertDialogTrigger>
          <AlertDialogContent size="sm" finalFocus={returnFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle>Écarter {describe(selection?.ids.length ?? affected.length)} ?</AlertDialogTitle>
              <AlertDialogDescription>Le motif « Légende ou détail » sera ajouté à chaque retrait. Enregistrez ensuite les modifications.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Annuler</AlertDialogCancel>
              <AlertDialogAction variant="danger" disabled={!canRemove} onClick={() => {
                if (selection && canRemove) {
                  marks.removeLegendMarks(selection.ids);
                  setSelection(null);
                }
              }}>Écarter avec le motif Légende ou détail</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  );
}
