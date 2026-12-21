"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { outlinePlansAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";
import { PlanReadingDialog } from "@/components/takeoff/PlanReadingDialog";
import { Button } from "@/components/ui/button";
import type { PlanSheet } from "@/lib/takeoff/plan-sheet";
import type { ReadingRecovery } from "@/lib/takeoff/reading-recovery";

export type ResumeSelection = {
  projectId: string; viewerKey: string; name: string; href: string; reading: ReadingRecovery;
};

/** Re-read the current plan on every click, independently of the notification's age and cached sheets. */
export default function AnalysisResume({ selection, onBusyChange, onClose, onDone, onNavigate }: {
  selection: ResumeSelection;
  onBusyChange: (sending: boolean) => void;
  onClose: () => void;
  onDone: (message: string) => void;
  onNavigate: () => void;
}) {
  const { projectId, viewerKey, name, href, reading } = selection;
  const [sheet, setSheet] = useState<PlanSheet | null>();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    heading.current?.focus();
    void outlinePlansAction(projectId, viewerKey).then(result => {
      if (active) setSheet(result.ok && result.data.dispatch && result.data.sheet.canPrepare ? result.data.sheet : null);
    }).catch(() => { if (active) setSheet(null); });
    return () => { active = false; };
  }, [projectId, viewerKey]);
  const row = sheet?.rows.find(plan => {
    const last = plan.attempts.find(a => a.state !== "hand");
    const saved = last?.recovery;
    return plan.confirmed && !plan.uncertainCoverage && last?.state === "failed" && last.id === reading.jobId &&
      saved?.jobId === reading.jobId && saved.mode === reading.mode && saved.calls === reading.calls && saved.total === reading.total;
  });
  return <section className="max-h-[min(74dvh,38rem)] space-y-3 overflow-y-auto p-2 text-sm wrap-anywhere">
    <h3 ref={heading} tabIndex={-1} className="font-semibold">{name}</h3>
    {sheet && row ? <PlanReadingDialog projectId={projectId} sheet={sheet} rows={[row]} all={false}
      title="Reprendre le métré" inlineResume={{ onBusyChange }} onClose={onClose} onDone={onDone} /> : <>
      {sheet === undefined ? <p role="status">Vérification du relevé…</p> : <>
        <p role="alert">{sheet
          ? "Ce relevé ne correspond plus à la dernière lecture ou aux réglages actuels."
          : "Impossible de vérifier le relevé et vos droits de reprise."} Aucune lecture lancée.</p>
        <Link prefetch={false} onClick={onNavigate} className="block font-medium text-primary underline" href={href}>
          Vérifier le métré
        </Link>
      </>}
      <Button variant="outline" className="w-full" onClick={onClose}>Retour au suivi</Button>
    </>}
  </section>;
}
