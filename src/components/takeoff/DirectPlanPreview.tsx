"use client";

import { ChevronLeft, ChevronRight, FileText, Maximize, Ruler, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { measurementPages, planReviewCount } from "@/lib/takeoff/scope-restrictions";
import { planLabel, planScale } from "./preparation-plan-list";
import { TakeoffPlanChooserPreview } from "./TakeoffPlanChooserPreview";
import styles from "./DirectPreparation.module.css";

export function DirectPlanPreview({ projectId, plan, areas, replacesCalibration, details }: {
  projectId: string; plan: TakeoffPreparationSource; areas: TakeoffPlanArea[];
  replacesCalibration: (id: string, page: number) => boolean; details: () => void;
}) {
  const { title, level, number } = planLabel(plan);
  const documentId = plan.document_id;
  const [url, setUrl] = useState<string | null>();
  const [chosenPage, select] = useState<number>();
  const pages = measurementPages(plan);
  const page = chosenPage && pages.includes(chosenPage) ? chosenPage : areas.find(area => pages.includes(area.page))?.page ?? pages[0];
  const index = pages.indexOf(page);
  const count = planReviewCount(plan);
  const scale = planScale(plan, page, { replacesCalibration });
  useEffect(() => {
    let current = true;
    void getTakeoffPreparationSourcePreviewAction({ projectId, documentId })
      .then(result => unwrapTakeoffActionResult(result).url)
      .then(href => { if (current) setUrl(href); }, () => { if (current) setUrl(null); });
    return () => { current = false; };
  }, [projectId, documentId]);
  const scope = areas.length ? { documentId, areas } : undefined;
  const preview = { href: url?.split("#")[0] ?? null, name: plan.document_name, firstPage: page, scope };
  return <section className={styles.document} aria-label="Plan retenu">
    <div className={styles.toolbar}>
      <div className="min-w-0">
        <h3 className="text-base font-semibold tracking-tight wrap-anywhere">{title}</h3>
        <span className="typo-data text-xs text-muted-foreground">{[number, level].filter(Boolean).join(" · ")}</span>
      </div>
      <Dialog>
        <DialogTrigger render={<Button type="button" variant="outline" size="sm" disabled={!url} />}>
          <Maximize aria-hidden /> Agrandir
        </DialogTrigger>
        <DialogContent size="full" className="max-h-[95dvh] overflow-auto">
          <DialogTitle className="pr-8 wrap-anywhere">{title}</DialogTitle>
          <TakeoffPlanChooserPreview {...preview} />
        </DialogContent>
      </Dialog>
    </div>
    <div className={styles.paper}>
      {url === undefined ? <p role="status">Ouverture du plan…</p> : <TakeoffPlanChooserPreview {...preview} fixedPage overview />}
    </div>
    <div className={styles.legend}>
      {pages.length > 1 ? <Button type="button" variant="outline" size="icon-sm" disabled={!index}
        onClick={() => select(pages[index - 1])} aria-label="Page de mesure précédente"><ChevronLeft /></Button> : <FileText size={16} aria-hidden />}
      <span aria-live="polite">Page {page}{count ? ` sur ${count}` : ""}</span>
      {pages.length > 1 && <Button type="button" variant="outline" size="icon-sm" disabled={index === pages.length - 1}
        onClick={() => select(pages[index + 1])} aria-label="Page de mesure suivante"><ChevronRight /></Button>}
      {scale && <span className="flex items-center gap-1"><Ruler size={16} aria-hidden />{scale}</span>}
      <Button type="button" variant="link" className="ml-auto min-h-11" size="sm" onClick={details}>
        <SlidersHorizontal aria-hidden /> Échelles et détails
      </Button>
    </div>
  </section>;
}
