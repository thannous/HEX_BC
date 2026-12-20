"use client";

import { ArrowUpRight, BellIcon, ListTree, LoaderCircle } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useId, useRef, useState } from "react";
import type { TakeoffAnalysisTarget } from "@/lib/takeoff/analysis-settings-contract";

import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";

import styles from "../DashboardShell.module.css";

const LABEL = "Suivi des analyses";
const OutlineDialog = dynamic(() => import("@/components/takeoff/TakeoffEstimateOutline")
  .then(module => module.OutlineDialog));

// A one-plan success links straight to its review. Its line id still identifies the original request,
// except for standalone jobs whose own id appears in both the line and the review address.
function outlineTarget(line: AnalysisProgress["affaires"][number]["lines"][number]): TakeoffAnalysisTarget {
  const job = line.href.includes("?job=") || line.href.includes("/takeoff/" + line.id + "/review");
  return { kind: job ? "job" : "request", id: line.id };
}

export default function AnalysisProgressPopover({ viewerKey, questions = [], side = "bottom", affaires, hasUnread, active, isReading, open, unavailable, pageCursor, nextCursor, onPageChange, onOpenChange, onSeen }: {
  viewerKey: string;
  questions?: AnalysisProgress["questions"];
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
}) {
  const unreadDescription = useId();
  const pending = questions.length;
  const questionLabel = pending === 1 ? "1 question de l’IA en attente" : pending + " questions de l’IA en attente";
  const [outline, setOutline] = useState<{ projectId: string; name: string; target: TakeoffAnalysisTarget; viewerKey: string; questionKey?: string } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const element = list.current;
    if (!open || !element) return;
    const observedKeys = new WeakMap<Element, string>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const keys = observedKeys.get(entry.target);
        if (keys && keys === (entry.target as HTMLElement).dataset.completionKeys &&
            entry.isIntersecting && entry.intersectionRatio >= 0.5) onSeen(keys.split(","));
      }
    }, { root: element, threshold: 0.5 });
    const observe = () => element.querySelectorAll<HTMLElement>("[data-completion-keys]").forEach((row) => {
      const keys = row.dataset.completionKeys;
      if (keys) {
        observedKeys.set(row, keys);
        observer.observe(row);
      }
    });
    // Start observing after the popup's entrance and only while these rows are mounted.
    let disposed = false;
    const frame = requestAnimationFrame(async () => {
      await Promise.allSettled(element.closest("[data-slot='popover-content']")?.getAnimations().map((animation) => animation.finished) ?? []);
      if (!disposed) observe();
    });
    const refreshVisibility = () => {
      if (document.visibilityState !== "visible") return;
      observer.disconnect();
      observe();
    };
    document.addEventListener("visibilitychange", refreshVisibility);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", refreshVisibility);
      observer.disconnect();
    };
  }, [affaires, open, onSeen]);

  return (
    <>
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon" />}
        className={styles.action}
        aria-label={LABEL}
        data-active={active || undefined}
        aria-description={pending ? questionLabel : isReading ? "Analyse en cours" : undefined}
        aria-describedby={hasUnread ? unreadDescription : undefined}
      >
        {isReading ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />
          : <BellIcon aria-hidden="true" />}
        {/* Shown beside the bell when the shell's rail opens to its full form. */}
        <span className={styles.railLabel}>{LABEL}</span>
        {pending > 0 && <span role="status" className="absolute top-0 left-6 min-w-4 rounded-full bg-primary px-1 text-center text-xs font-semibold text-primary-foreground">
          {pending}<span className="sr-only">{pending === 1 ? " question de l’IA en attente" : " questions de l’IA en attente"}</span>
        </span>}
        {hasUnread && <span id={unreadDescription} className={pending ? "sr-only" : styles.unread}>
          <span className="sr-only">Résultats d’analyse non consultés</span>
        </span>}
      </PopoverTrigger>
      <PopoverContent side={side} align="end" sideOffset={8}
        className="no-print w-[min(27rem,calc(100vw-1rem))] border border-border p-4 max-sm:left-[max(0.5rem,calc(50vw-13.5rem))]!">
        <PopoverTitle className="px-2 text-base font-semibold">{LABEL}</PopoverTitle>
        {pending > 0 && <div className="max-h-[24dvh] space-y-1 overflow-y-auto rounded-control bg-muted p-2">
          <h3 className="text-sm font-semibold">{questionLabel}</h3>
          {questions.map(({ key, projectId, name, target }, i) =>
            <Button key={[projectId, target.kind, target.id, key].join(":")} variant="link" size="sm" className="w-full justify-start px-0"
              onClick={() => {
                setOutline({ projectId, name, viewerKey, target, questionKey: key });
                onOpenChange(false);
              }}>
              <span className="truncate">{name} · Répondre{pending > 1 ? " à la question " + (i + 1) : ""}</span>
              <ArrowUpRight aria-hidden="true" />
            </Button>)}
        </div>}
        {affaires.length > 0 ? (
          <ul ref={list} key={pageCursor} className="max-h-[min(60dvh,30rem)] space-y-4 overflow-y-auto">
            {affaires.map((affaire) => (
              <li key={affaire.id} className="min-w-0 rounded-control border border-border p-2">
                <h3 className="mb-1 break-words px-2 text-sm font-semibold">{affaire.name}</h3>
                <ul className="space-y-1">
                  {affaire.lines.map((line) => (
                    <li key={`${line.kind}:${line.id}`} data-completion-keys={line.completionKeys.length ? line.completionKeys.join(",") : undefined}>
                      <NavigationLink href={line.href} prefetch={false} onClick={() => {
                        onSeen(line.completionKeys);
                        onOpenChange(false);
                      }}
                        className="flex items-start justify-between gap-2 rounded-tag px-2 py-2 hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                        <span className="min-w-0 break-words">
                          <span className="block text-xs font-medium text-muted-foreground">{line.kind === "dossier" ? "Dossier" : "Métré"}</span>
                          <span className="block">{line.status}</span>
                          {line.detail && <span className="block text-xs text-muted-foreground">{line.detail}</span>}
                        </span>
                        <ArrowUpRight size={15} className="mt-1 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </NavigationLink>
                      {line.kind === "takeoff" &&
                        <Button variant="link" size="sm" className="min-h-11 px-2"
                          onClick={() => {
                            setOutline({ projectId: affaire.id, name: affaire.name, viewerKey, target: outlineTarget(line) });
                            onOpenChange(false);
                          }}>
                          <ListTree aria-hidden="true" />Structure du devis
                        </Button>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : pending ? null : (
          <p className="px-2 text-muted-foreground" role="status">
            {unavailable ? "Le suivi est momentanément indisponible." : "Aucune analyse à suivre."}
          </p>
        )}
        {pageCursor || nextCursor ? (
          <div className="flex flex-wrap justify-end gap-2 px-2">
            {pageCursor && <Button variant="ghost" size="sm" onClick={() => onPageChange(null)}>Première page des analyses</Button>}
            {nextCursor && <Button variant="outline" size="sm" onClick={() => onPageChange(nextCursor)}>Afficher la suite</Button>}
          </div>
        ) : null}
        <NavigationLink
          href="/dashboard/notifications"
          prefetch={false}
          aria-current={active ? "page" : undefined}
          onClick={() => onOpenChange(false)}
          className={buttonVariants({ variant: "outline", className: "min-h-11" })}
        >
          Toutes les notifications
        </NavigationLink>
      </PopoverContent>
    </Popover>
    {outline && outline.viewerKey === viewerKey && <OutlineDialog {...outline} close={() => setOutline(null)} />}
    </>
  );
}
