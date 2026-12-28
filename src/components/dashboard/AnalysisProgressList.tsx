"use client";

import { ArrowUpRight, CircleAlert, CircleCheck, Clock3, FileText, ListTree } from "lucide-react";
import { useEffect, useRef } from "react";
import useSWR from "swr";
import { readInterruptedControlsAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { TakeoffReadingProgress } from "@/components/takeoff/TakeoffReadingProgress";
import { Button } from "@/components/ui/button";
import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import { isBriefProgress } from "@/lib/affaires/analysis-progress-path";
import { followPageAnchor } from "@/lib/navigation/page-anchor";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { ReadingRecovery } from "@/lib/takeoff/reading-recovery";
import type { TakeoffAnalysisTarget } from "@/lib/takeoff/analysis-settings-contract";

// A one-plan success links straight to its review. Its line id still identifies the original request,
// except for standalone jobs whose own id appears in both the line and the review address.
function outlineTarget(line: AnalysisProgressLine): TakeoffAnalysisTarget {
  const job = line.href.includes("?job=") || line.href.includes("/takeoff/" + line.id + "/review");
  return { kind: job ? "job" : "request", id: line.id };
}

const attention = {
  documents: "Vérifier les documents en échec",
  classification: "Vérifier le classement",
  request: "Vérifier les prérequis du métré",
  review: "Vérifier les quantités",
};

const briefIcons = {
  waiting: [Clock3, "text-muted-foreground"], reading: [FileText, "text-primary"],
  finished: [CircleCheck, "text-success"], interrupted: [CircleAlert, "text-danger"],
} as const;

function BriefProgress({ line }: { line: AnalysisProgressLine }) {
  const [Icon, color] = briefIcons[line.state === "finished" && line.detail ? "interrupted" : line.state];
  return <span className="flex min-w-0 flex-1 items-start gap-2">
    <Icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${color}`} />
    <span className="min-w-0 flex-1 break-words">
      <span aria-live="polite" aria-atomic="true">
        <span className="font-medium">{line.status}</span>
        {line.detail && <span className="mt-1 block text-xs text-muted-foreground">{line.detail}</span>}
      </span>
      {line.state === "reading" && <span role="progressbar" aria-label="Synthèse du brief"
        className="mt-2 block h-1 overflow-hidden rounded-full bg-primary/10">
        <span className="block h-full w-[30%] rounded-full bg-primary motion-safe:animate-[navigation-progress_1.4s_ease-in-out_infinite] motion-reduce:hidden" />
      </span>}
    </span>
  </span>;
}

function PlanProgress({ viewerKey, projectId, line, close, onResume }: {
  viewerKey: string; projectId: string; line: AnalysisProgressLine; close: () => void;
  onResume: (saved: ReadingRecovery) => void;
}) {
  const target = outlineTarget(line);
  const failures = line.readings?.filter(r => r.issue === "control").map(r => r.recovery?.jobId ?? r.rereadJobId).filter(Boolean);
  const { data, error } = useSWR(failures?.length
    ? ["interrupted-controls", viewerKey, projectId, target, failures, line.updatedAt] : null,
    async () => unwrapTakeoffActionResult(await readInterruptedControlsAction(projectId, target, viewerKey)),
    { shouldRetryOnError: false });
  return <TakeoffReadingProgress readings={line.readings ?? []} compact projectId={projectId}
    activityHref={line.href} controls={error ? undefined : data} onResume={onResume} onNavigate={close} />;
}

export default function AnalysisProgressList({ affaires, onSeen, close, showOutline, viewerKey, resume }: {
  affaires: AnalysisProgress["affaires"];
  viewerKey: string;
  resume: (projectId: string, name: string, href: string, reading: ReadingRecovery) => void;
  onSeen: (keys: string[]) => void;
  close: () => void;
  showOutline: (outline: { projectId: string; name: string; target: TakeoffAnalysisTarget }) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const element = list.current;
    if (!element) return;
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
  }, [affaires, onSeen]);

  return (
    <ul ref={list} className="max-h-[min(66dvh,30rem)] space-y-3 overflow-y-auto">
      {affaires.map((affaire) => (
        <li key={affaire.id} className="min-w-0 rounded-control border border-border p-2">
          <h3 className="mb-1 break-words px-2 text-sm font-semibold">{affaire.name}</h3>
          <ul className="space-y-1">
            {affaire.lines.map((line) => (
              <li key={`${line.kind}:${line.id}`}>
                <NavigationLink href={line.href} prefetch={false} onNavigate={followPageAnchor(line.href)} onClick={() => {
                  onSeen(line.completionKeys);
                  close();
                }}
                  data-completion-keys={line.completionKeys.length ? line.completionKeys.join(",") : undefined}
                  className="flex items-start justify-between gap-2 rounded-tag px-2 py-2 hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                  {isBriefProgress(line) ? <BriefProgress line={line} /> : <span className="min-w-0 break-words">
                    <span className="text-xs font-medium text-muted-foreground">{line.kind === "dossier" ? "Dossier" : "Métré"} - </span>
                    <span>{line.status}</span>
                    {line.detail && !(line.readings?.length === 1 && line.readings[0].state === "failed") && <span className="block text-xs text-muted-foreground">{line.detail}</span>}
                    {line.attention && <span className="mt-1 block font-medium text-primary underline">{attention[line.attention]}</span>}
                  </span>}
                  <ArrowUpRight size={15} className="mt-1 shrink-0 text-muted-foreground" aria-hidden="true" />
                </NavigationLink>
                {line.readings?.length ? <PlanProgress viewerKey={viewerKey} projectId={affaire.id} line={line}
                  onResume={reading => resume(affaire.id, affaire.name, line.href, reading)}
                  close={() => { onSeen(line.completionKeys); close(); }} /> : null}
                {line.kind === "takeoff" &&
                  <Button variant="link" size="sm" className="min-h-11 px-2"
                    onClick={() => {
                      showOutline({ projectId: affaire.id, name: affaire.name, target: outlineTarget(line) });
                      close();
                    }}>
                    <ListTree aria-hidden="true" />Structure du devis
                  </Button>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
