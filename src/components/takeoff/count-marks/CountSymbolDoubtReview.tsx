"use client";

import { useState, type RefObject } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { sameSymbolPage, searchedSymbolPage, useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { canRemoveRecordedCountMark, shownSearchProposal, symbolSearchDoubts, type CountMarkShown } from "@/lib/takeoff/count-marks-view";
import { symbolDoubtSummary } from "@/lib/takeoff/symbol-doubt-words";
import { boxContains } from "@/lib/takeoff/vectors/geometry";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The answers a removal erases: the marks among them already retained, an answer the member gave in this review or
 * saved before. A removal that erases none is undone like any change not saved; one that erases some asks first.
 */
export const erasedAnswers = (targets: readonly Pick<CountMarkShown, "state">[]) => targets.filter(({ state }) => state === "retained").length;

/**
 * One gesture removing several of the search's marks of the sheet shown, each with the reason « Pas ce poste », as one
 * change to save. When it would erase answers already given (marks retained), it asks first and says how many.
 */
function BulkRemoval({ label, question, detail, targets, disabled, returnFocus }: {
  label: string; question: string; detail: string; targets: readonly CountMarkShown[]; disabled: boolean;
  returnFocus: RefObject<HTMLHeadingElement | null>;
}) {
  const marks = useCountMarks();
  const [asked, setAsked] = useState<string[] | null>(null);
  if (!marks) return null;
  const ids = targets.map(({ markId }) => markId);
  const erased = erasedAnswers(targets);
  if (!erased) {
    return <Button size="xs" variant="outline" disabled={disabled} onClick={() => marks.removeMarks(ids, "not_this_item")}>{label}</Button>;
  }
  // The marks asked about are those removed: a change of the sheet meanwhile (a mark decided, read again) asks anew.
  const unchanged = asked !== null && asked.length === ids.length && ids.every((id) => asked.includes(id));
  const answers = count(erased, "réponse", "réponses");
  return (
    <AlertDialog open={asked !== null} onOpenChange={(open) => setAsked(open ? ids : null)}>
      <AlertDialogTrigger render={<Button size="xs" variant="outline" disabled={disabled} />}>{label}</AlertDialogTrigger>
      <AlertDialogContent size="sm" finalFocus={returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{question}</AlertDialogTitle>
          <AlertDialogDescription>
            {detail} Cela efface {erased === 1 ? "1 réponse déjà donnée : un repère retenu sera retiré."
              : `${erased} réponses déjà données : ${erased} repères retenus seront retirés.`} Le motif « Pas ce poste » sera ajouté
            à chaque retrait. Enregistrez ensuite les modifications.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Annuler</AlertDialogCancel>
          <AlertDialogAction variant="danger" disabled={!unchanged || disabled} onClick={() => {
            if (unchanged && marks.removeMarks(ids, "not_this_item")) setAsked(null);
          }}>Écarter et effacer {answers}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * A symbol search's doubts on the sheet shown (symbol-doubts.ts): how many copies it asks about, how many more it only
 * announces and how many it set aside, and two gestures over the sheet's marks of the search: « Écarter tous les
 * douteux » removes its doubtful copies; « Ne garder que ce repère », on the sheet of the example framed as an equipment,
 * removes every other mark it proposed there. Neither touches the copies of an earlier search of the poste. Each removes them with the reason « Pas ce poste », to save.
 */
export function CountSymbolDoubtReview({ returnFocus }: { returnFocus: RefObject<HTMLHeadingElement | null> }) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const current = search?.current ?? null;
  const report = search?.result?.report;
  const sheet = report?.plans.find(({ answerId }) => answerId === current?.answerId)?.pages.find(({ page }) => page === current?.page);
  const editable = !!(search && marks?.canEdit && current && sheet && searchedSymbolPage(sheet) && !search.previousSearch
    && search.result?.stale === false && !search.checkingScope && !search.selecting && marks.page === current.page
    && marks.planFrame?.painted && marks.planFrame.drawing?.answerId === current.answerId && !marks.pointingBlocked);
  if (!marks || !report || !sheet || !editable) return null;
  const example = report.example;
  // Only the copies of the search shown: those of an earlier search of the poste on this sheet, retained or not, stay.
  const ofSearch = shownSearchProposal(marks.shown, example);
  const found = marks.shown.filter((mark) => mark.mark && canRemoveRecordedCountMark(mark.state) && ofSearch(mark.mark));
  const doubtful = found.filter((mark) => symbolSearchDoubts({ proposals: [ofSearch(mark.mark)!] }).length);
  const kept = example.isEquipment && sameSymbolPage(current, example)
    ? found.find((mark) => boxContains(example.box, mark)) : undefined;
  const others = kept ? found.filter((mark) => mark !== kept) : [];
  const summary = symbolDoubtSummary({ doubtful: doubtful.length, unpresented: sheet.unpresented, setAside: sheet.setAside });
  if (!summary && !others.length) return null;
  const disabled = marks.saving || marks.reloading || marks.readFailed;
  // The legend band above offers the same loading on the sheet where legend areas are drawn: one button is enough.
  const source = search.source;
  const legendLoads = !!source && sameSymbolPage(current, source)
    && search.selection.exclusions.some((area) => sameSymbolPage(source, area));
  if (marks.loaded?.nextAfter && legendLoads && !summary) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface-subtle px-4 py-2 text-xs"
      data-testid="symbol-doubt-review">
      {summary ? <p role="status">{summary}</p> : null}
      {marks.loaded?.nextAfter ? (legendLoads ? null
        : <Button size="xs" variant="outline" disabled={marks.reloading} onClick={marks.loadMore}>Charger les repères restants de la feuille</Button>
      ) : <>
        {doubtful.length ? <BulkRemoval label="Écarter tous les douteux" targets={doubtful} disabled={disabled} returnFocus={returnFocus}
          question={`Écarter ${count(doubtful.length, "copie douteuse", "copies douteuses")} de cette feuille ?`}
          detail="Les copies que la recherche a mises en doute sur cette feuille seront retirées." /> : null}
        {others.length ? <BulkRemoval label="Ne garder que ce repère" targets={others} disabled={disabled} returnFocus={returnFocus}
          question="Ne garder que le repère encadré ?"
          detail={`${count(others.length, "autre repère proposé", "autres repères proposés")} par la recherche sur cette feuille ${others.length === 1 ? "sera retiré" : "seront retirés"}.`} /> : null}
      </>}
    </div>
  );
}
