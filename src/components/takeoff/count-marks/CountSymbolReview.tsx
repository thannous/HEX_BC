"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountSymbolCandidate } from "@/components/takeoff/count-marks/CountSymbolCandidate";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountSymbolVerifyPage, sameSymbolPage, searchedSymbolPage, useCountSymbolSearch, type SymbolReviewPlace } from "@/components/takeoff/count-marks/CountSymbolSearch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { COUNT_MARKS_EDIT_LIMIT } from "@/lib/takeoff/count-marks-contracts";
import { canRemoveRecordedCountMark, symbolSearchProposal, type CountMarkPoint } from "@/lib/takeoff/count-marks-view";
import { boxContains } from "@/lib/takeoff/vectors/geometry";

export function CountSymbolReview({ enabled }: { enabled: boolean }) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const review = useCountSymbolReviewQueue();
  const queue = review?.queue;
  const setQueue = review?.setQueue;
  const positioned = useRef<{ id: string; centre: (point: CountMarkPoint) => void } | null>(null);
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
  const candidate = ready ? marks.shown.find((mark) =>
    (mark.state === "proposed" || mark.state === "to_attribute") && symbolSearchProposal(mark.mark)) : undefined;
  const proposal = symbolSearchProposal(candidate?.mark);
  const id = candidate?.markId;
  const atEditLimit = (marks?.draft?.entries.length ?? 0) >= COUNT_MARKS_EDIT_LIMIT;
  const cannotDecide = !id || atEditLimit || !!marks?.question || !!marks?.dialog;
  const next = queue?.[1];
  const saveBeforeNext = !!next && sheet?.answerId !== next.answerId && !!marks?.draft?.entries.length;
  const select = marks?.select;
  const centre = marks?.planFrame?.centre;
  const canAdvance = ready && !id && !marks.loaded?.nextAfter && !marks.question && !marks.dialog && !saveBeforeNext;
  useEffect(() => {
    if (!id || !proposal || !centre) {
      positioned.current = null;
      return;
    }
    const prior = positioned.current;
    if (prior?.id === id && prior.centre === centre) return;
    positioned.current = { id, centre };
    if (prior?.id !== id) select?.(id, { centre: false, announce: false });
    // The plan frame can resize when the controls for a newly drawn sheet replace their loading state.
    centre(proposal);
    if (document.activeElement === document.body) retain.current?.focus({ preventScroll: true });
  }, [centre, id, proposal, select]);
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
    const sheets = search.result.report.plans.flatMap((plan) => plan.pages.filter(searchedSymbolPage)
      .map(({ page }) => ({ plan, page, answerId: plan.answerId })));
    const index = sheets.findIndex((entry) => sameSymbolPage(search.current, entry));
    const ordered = index > 0 ? [...sheets.slice(index), ...sheets.slice(0, index)] : sheets;
    setQueue?.(ordered);
    if (ordered[0] && index < 0) search.openPage(ordered[0].plan, ordered[0].page);
  }

  if (!enabled || !review || !search?.result || !marks || (!queue && !marks.canEdit)) return null;
  return (
    <section className="shrink-0 space-y-1 border-b border-border bg-surface px-3 py-1.5" aria-label="Revue guidée des symboles">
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
          </div>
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
      ) : null}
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
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-warning-light px-3 py-1.5 text-xs">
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
