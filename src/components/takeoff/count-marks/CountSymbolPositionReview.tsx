"use client";

import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { checkSymbolPositions } from "@/lib/takeoff/count-marks-position-check";
import { plural } from "@/lib/text/plural";

import { useCountMarks } from "./CountMarksScope";
import { searchedSymbolPage, useCountSymbolSearch } from "./CountSymbolSearch";

/** Recentrer le plan sur la détection d'origine ne change ni la sélection ni la quantité. */
export function CountSymbolPositionReview() {
  const [open, setOpen] = useState(false);
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const current = search?.current;
  const report = search?.result?.report;
  const plan = report?.plans.find(({ answerId }) => answerId === current?.answerId);
  const sheet = plan?.pages.find(({ page }) => page === current?.page);
  const ready = !!(marks?.canEdit && marks.loaded && !marks.loaded.nextAfter && !marks.readFailed && !marks.reloading
    && !marks.staleEntries.size && !marks.pointingBlocked && marks.mode.kind === "idle" && current && sheet && sheet.matches > 0 && searchedSymbolPage(sheet)
    && marks.loaded.answerId === current.answerId && marks.page === current.page && marks.planFrame?.painted
    && marks.planFrame.drawing?.answerId === current.answerId && search?.result?.stale === false
    && !search.previousSearch && !search.checkingScope && !search.selecting && !search.busy);
  const shown = marks?.shown;
  const size = marks?.pageSize;
  const check = useMemo(() => {
    if (!ready || !shown || !size || !report || !plan || !sheet) return null;
    // Une relance conserve les preuves déjà enregistrées. Appliquer les exclusions
    // du dernier rapport à toutes les copies du même PDF, comme le lecteur serveur.
    const areas = report.example.isEquipment ? report.exclusions : [report.example, ...report.exclusions];
    const excluded = areas.filter((area) => area.page === sheet.page &&
      report.plans.some((other) => other.answerId === area.answerId && other.sha256 === plan.sha256));
    return checkSymbolPositions(shown, report.example, size, excluded.map(({ box }) => box));
  }, [ready, shown, size, report, plan, sheet]);
  if (!marks || !check || (!check.duplicates.length && !check.missing.length)) return null;

  const { duplicates, missing } = check;
  const summary = [
    duplicates.length && plural(duplicates.length, "doublon possible", "doublons possibles"),
    missing.length && plural(missing.length, "détection sans repère retenu", "détections sans repère retenu"),
  ].filter(Boolean).join(" · ");
  return (
    <Disclosure label={summary} open={open} onOpenChange={setOpen} className="shrink-0 border-b border-border bg-warning-light px-4"
      contentClassName="flex flex-wrap gap-1 pt-1">
      {open && <>
        {duplicates.map(({ point, nearby }) => (
          <Button key={point.proposalId} size="xs" variant="outline" className="h-auto min-h-7 max-w-full whitespace-normal pointer-coarse:min-h-11"
            onClick={() => marks.centreOn(marks.page, point)}>
            Voir les repères {nearby[0]} et {nearby[1]}{nearby.length > 2 ? ` (+${nearby.length - 2})` : ""}
          </Button>
        ))}
        {missing.map(({ point, number }) => (
          <Button key={point.proposalId} size="xs" variant="outline" className="h-auto min-h-7 max-w-full whitespace-normal pointer-coarse:min-h-11"
            onClick={() => marks.centreOn(marks.page, point)}>
            Voir la détection du repère {number}
          </Button>
        ))}
      </>}
    </Disclosure>
  );
}
