"use client";

import { ChevronLeft, ChevronRight, FileText, Maximize, Ruler, SlidersHorizontal } from "lucide-react";
import { useEffect, useState, type ComponentProps } from "react";
import { getTakeoffPreparationSourcePreviewAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { getAffaireIntakeFileTypeLabel, inferAffaireIntakeMimeType } from "@/lib/affaires/intake";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { measurementPages, planReviewCount } from "@/lib/takeoff/scope-restrictions";
import { planLabel, planScale } from "./preparation-plan-list";
import { TakeoffPlanChooserPreview } from "./TakeoffPlanChooserPreview";
import styles from "./DirectPreparation.module.css";

/**
 * The plan's preview on a link asked when it is mounted. The link lives two minutes: each reader asks for its own, « Agrandir »
 * never opens the one the sheet was read from.
 */
function SourcePreview({ projectId, documentId, ...preview }: {
  projectId: string; documentId: string;
} & Omit<ComponentProps<typeof TakeoffPlanChooserPreview>, "href">) {
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    let current = true;
    void getTakeoffPreparationSourcePreviewAction({ projectId, documentId })
      .then(result => unwrapTakeoffActionResult(result).url)
      .then(href => { if (current) setUrl(href); }, () => { if (current) setUrl(null); });
    return () => { current = false; };
  }, [projectId, documentId]);
  if (url === undefined) return <p role="status">Ouverture du plan…</p>;
  return <TakeoffPlanChooserPreview {...preview} href={url?.split("#")[0] ?? null} />;
}

export function DirectPlanPreview({ projectId, plan, areas, replacesCalibration, page, select, details }: {
  projectId: string; plan: TakeoffPreparationSource; areas: TakeoffPlanArea[];
  page: number; select: (page: number) => void;
  replacesCalibration: (id: string, page: number) => boolean; details: () => void;
}) {
  const { title, level, number } = planLabel(plan);
  // A display name may end in a revision such as R.01 instead of a file extension.
  const fileName = inferAffaireIntakeMimeType(plan.document_name) ? plan.document_name : "";
  const format = getAffaireIntakeFileTypeLabel(fileName, plan.mime_type);
  const documentId = plan.document_id;
  const [pdfPages, setPdfPages] = useState<number>();
  const pages = measurementPages(plan);
  const index = pages.indexOf(page);
  // The arrows follow the measurement scope, but the denominator is the whole file.
  const count = pdfPages ?? planReviewCount(plan);
  const scale = planScale(plan, page, { replacesCalibration });
  const scope = areas.length ? { documentId, areas } : undefined;
  const preview = { projectId, documentId, name: plan.document_name, firstPage: page, scope };
  return <section className={styles.document} aria-label="Plan retenu">
    <div className={styles.toolbar}>
      <div className="flex min-w-0 items-center gap-2">
        <Badge variant="brand" className="gap-1 font-semibold">
          <FileText aria-hidden />{format === "—" ? "Fichier" : format}
        </Badge>
        <div className="min-w-0">
          <h3 className="text-base font-semibold tracking-tight wrap-anywhere">{title}</h3>
          <span className="typo-data text-xs text-muted-foreground">{[number, level && !title.includes(level) && level].filter(Boolean).join(" - ")}</span>
        </div>
      </div>
      <Dialog>
        <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
          <Maximize aria-hidden /> Agrandir
        </DialogTrigger>
        <DialogContent size="full" className="max-h-[95dvh] overflow-auto">
          <DialogTitle className="pr-8 wrap-anywhere">{title}</DialogTitle>
          <SourcePreview {...preview} />
        </DialogContent>
      </Dialog>
    </div>
    <div className={styles.paper}>
      <SourcePreview {...preview} fixedPage overview onPageCount={setPdfPages} />
    </div>
    <div className={styles.legend}>
      <div className="flex items-center gap-2">
        {pages.length > 1 && <Button type="button" variant="outline" size="icon-sm" disabled={index <= 0}
          onClick={() => select(pages[index - 1])} aria-label="Page de mesure précédente"><ChevronLeft /></Button>}
        <span className="whitespace-nowrap font-medium tabular-nums text-foreground" aria-live="polite" aria-atomic="true">
          Page {page} / {count ?? "?"}
        </span>
        {pages.length > 1 && <Button type="button" variant="outline" size="icon-sm" disabled={index < 0 || index === pages.length - 1}
          onClick={() => select(pages[index + 1])} aria-label="Page de mesure suivante"><ChevronRight /></Button>}
      </div>
      {scale && <span className="flex items-center gap-1"><Ruler size={16} aria-hidden />{scale}</span>}
      <Button type="button" variant="link" className="ml-auto min-h-11" size="sm" onClick={details}>
        <SlidersHorizontal aria-hidden /> Échelles et détails
      </Button>
    </div>
  </section>;
}
