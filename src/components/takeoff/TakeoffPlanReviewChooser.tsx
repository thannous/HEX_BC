"use client";

import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useIsMobileViewport } from "@/hooks/useIsTablet";
import { COUNT_FORMAT } from "@/lib/format/fr";
import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";
import { cn } from "@/lib/utils";

import type { TakeoffReading } from "./TakeoffAnalysisOverviewReadings";
import { TakeoffPlanChooserPreview } from "./TakeoffPlanChooserPreview";

type PlanReview = TakeoffReading["reviews"][number];

export function TakeoffPlanReviewChooser({ reviews, preferred, counts, date, href }: {
  reviews: PlanReview[];
  preferred: PlanReview;
  counts: ReadonlyMap<string, number | null>;
  date: string;
  href: (review: PlanReview) => string;
}) {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [mobilePreview, setMobilePreview] = useState(false);
  const isMobile = useIsMobileViewport();
  const selected = reviews.find((job) => job.id === selectedId) ?? preferred;
  const selectedButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const showList = !isMobile || !mobilePreview;
  const showPreview = !isMobile || mobilePreview;
  const pdfHref = selected.fileId ? attestedTakeoffPlanHref(selected.id, selected.fileId) : null;

  function changeOpen(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSelectedId(undefined);
      setMobilePreview(false);
    }
  }

  function select(job: PlanReview) {
    setSelectedId(job.id);
    if (isMobile) {
      setMobilePreview(true);
      window.requestAnimationFrame(() => backButton.current?.focus());
    }
  }

  function returnToPlans() {
    setMobilePreview(false);
    window.requestAnimationFrame(() => selectedButton.current?.focus());
  }

  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetTrigger render={<Button variant="outline" />}>Choisir un plan</SheetTrigger>
      <SheetContent className="min-w-0 gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-5xl">
        <SheetHeader className="shrink-0 border-b border-border-subtle pr-12">
          <SheetTitle>Revue des quantités</SheetTitle>
          <SheetDescription>Lecture du {date}</SheetDescription>
        </SheetHeader>
        <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)]">
          {showList ? (
            <ul className="min-h-0 min-w-0 space-y-1 overflow-y-auto p-2 md:border-r md:border-border-subtle">
              {reviews.map((job) => {
                const count = counts.get(job.id);
                const active = job.id === selected.id;
                return (
                  <li key={job.id}>
                    <Button type="button" variant="ghost" aria-pressed={active} ref={active ? selectedButton : undefined}
                      onClick={() => select(job)}
                      className="h-auto min-h-11 w-full justify-start whitespace-normal px-4 py-2 text-left text-foreground aria-pressed:bg-muted">
                      <span className="min-w-0">
                        <span className="block wrap-anywhere">{job.label}</span>
                        {job.sent || count != null ? <span className="block text-xs font-normal tabular-nums text-muted-foreground">
                          {job.sent ? "Envoyé au devis" : `${COUNT_FORMAT.format(count ?? 0)} à décider`}
                        </span> : null}
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {showPreview ? (
            <div className="flex min-h-0 min-w-0 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                {isMobile ? <Button ref={backButton} type="button" size="sm" variant="ghost" onClick={returnToPlans}>
                  <ArrowLeft aria-hidden="true" /> Retour aux plans
                </Button> : null}
                <h3 className="wrap-anywhere text-sm font-medium">{selected.label}</h3>
                {open ? <TakeoffPlanChooserPreview href={pdfHref} name={selected.label} firstPage={selected.firstPage ?? 1} /> : null}
              </div>
              <div className="flex shrink-0 justify-end border-t border-border-subtle p-4">
                <Link href={href(selected)} prefetch={false} className={cn(buttonVariants(), "w-full sm:w-auto")}>
                  Ouvrir la revue <ArrowRight aria-hidden="true" />
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
