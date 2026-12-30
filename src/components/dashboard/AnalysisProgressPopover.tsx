"use client";

import { BellIcon, LoaderCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useId, useState } from "react";
import type { TakeoffAnalysisTarget } from "@/lib/takeoff/analysis-settings-contract";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";

import styles from "../DashboardShell.module.css";

// Keep the navigation badge live without loading the plan list in every dashboard page.
const AnalysisProgressBody = dynamic(() => import("./AnalysisProgressBody"), {
  loading: () => <p role="status" className="px-2 text-muted-foreground">Chargement des analyses…</p>,
});
const LABEL = "Suivi des analyses";
const OutlineDialog = dynamic(() => import("@/components/takeoff/TakeoffEstimateOutline")
  .then(module => module.OutlineDialog));

export type ProgressPanelProps = {
  viewerKey: string;
  questions?: AnalysisProgress["questions"];
  controls?: AnalysisProgress["controls"];
  moreControls?: boolean;
  recent?: { shown: boolean; toggle: () => void };
  side?: "top" | "right" | "bottom";
  affaires: AnalysisProgress["affaires"];
  hasUnread: boolean;
  active: boolean;
  isReading: boolean;
  open: boolean;
  unavailable: boolean;
  pageCursor: string | null;
  nextCursor: string | null;
  onPageChange: (cursor: string | null) => void;
  onOpenChange: (open: boolean) => void;
  onSeen: (keys: string[]) => void;
};
export type OutlineSelection = { projectId: string; name: string; target: TakeoffAnalysisTarget; viewerKey: string; questionKey?: string };

export default function AnalysisProgressPopover(props: ProgressPanelProps) {
  const { viewerKey, questions = [], controls = [], moreControls, side = "bottom", hasUnread, active, isReading, open, onOpenChange } = props;
  const unreadDescription = useId();
  const [sending, setSending] = useState(false);
  function changeOpen(next: boolean) {
    if (sending && !next) return;
    onOpenChange(next);
  }
  const pending = questions.length;
  const count = controls.length;
  const controlLabel = count === 1 ? "1 ouvrage à reprendre" : count + (moreControls ? "+" : "") + " ouvrages à reprendre";
  const questionLabel = pending === 1 ? "1 question de l'IA en attente" : pending + " questions de l'IA en attente";
  const tasks = [pending && questionLabel, count && controlLabel].filter(Boolean).join(" - ");
  const [outline, setOutline] = useState<OutlineSelection | null>(null);
  return (
    <>
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon" />}
        className={styles.action}
        aria-label={LABEL}
        data-active={active || undefined}
        aria-description={tasks || (isReading ? "Analyse en cours" : undefined)}
        aria-describedby={hasUnread ? unreadDescription : undefined}
      >
        {isReading ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />
          : <BellIcon aria-hidden="true" />}
        {/* Shown beside the bell when the shell's rail opens to its full form. */}
        <span className={styles.railLabel}>{LABEL}</span>
        {tasks && <span role="status" className="absolute top-0 left-6 min-w-4 rounded-full bg-primary px-1 text-center text-xs font-semibold text-primary-foreground">
          <span aria-hidden="true">{pending + count}{moreControls && "+"}</span><span className="sr-only">{tasks}</span>
        </span>}
        {hasUnread && <span id={unreadDescription} className={tasks ? "sr-only" : styles.unread}>
          <span className="sr-only">Résultats d&apos;analyse non consultés</span>
        </span>}
      </PopoverTrigger>
      <PopoverContent side={side} align="end" sideOffset={8}
        className="no-print max-h-[calc(100dvh-1rem)] w-[min(27rem,calc(100vw-1rem))] overflow-y-auto border border-border p-4 max-sm:left-[max(0.5rem,calc(50vw-13.5rem))]! lg:has-[[data-plan-preview]]:w-[min(62rem,calc(100vw-5rem))]">
        <PopoverTitle className="px-2 text-base font-semibold">{LABEL}</PopoverTitle>
        {open && <AnalysisProgressBody key={viewerKey} {...props} questionLabel={questionLabel} controlLabel={controlLabel}
          setSending={setSending} close={() => changeOpen(false)} showOutline={setOutline} />}
      </PopoverContent>
    </Popover>
    {outline && outline.viewerKey === viewerKey && <OutlineDialog {...outline} close={() => setOutline(null)} />}
    </>
  );
}
