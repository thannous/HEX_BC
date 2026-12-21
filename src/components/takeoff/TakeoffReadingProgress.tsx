import Link from "next/link";
import type { ReadingRecovery } from "@/lib/takeoff/reading-recovery";
import type { InterruptedControl } from "@/lib/takeoff/estimate-outline";
import { ReadingInterruption } from "./ReadingInterruption";
import { CircleAlert, CircleCheck, CircleDashed, Clock3, LoaderCircle, Send, Square } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";

import type { ReadingLine, ReadingStep } from "@/lib/takeoff/reading-progress";

const icons = { waiting: Clock3, running: LoaderCircle, review: CircleCheck, sent: Send, failed: CircleAlert, stopped: Square };

const stepIcons = { done: CircleCheck, current: LoaderCircle, stopped: CircleAlert, next: CircleDashed, partial: CircleAlert };
const stepStates = { done: "Terminé", current: "En cours", stopped: "Interrompu", next: "À venir", partial: "À reprendre par ouvrage" };

function Steps({ steps, expanded }: { steps: ReadingStep[]; expanded: boolean }) {
  return <Disclosure label="Détail des étapes" defaultOpen={expanded} className="mt-1">
    <ol className="mt-1 space-y-2" aria-label="Étapes du plan">
      {steps.map(({ state, title, time }, index) => {
        const Icon = stepIcons[state];
        return <li key={index} aria-current={state === "current" ? "step" : undefined}
          className={`flex items-start gap-2 leading-normal ${state === "current" ? "font-semibold text-primary"
            : state === "partial" ? "font-semibold text-warning" : state === "stopped" ? "font-semibold text-danger" : state === "next" ? "text-muted-foreground" : ""}`}>
          <Icon aria-hidden="true" className={`size-4 shrink-0 ${state === "done" ? "text-success"
            : state === "current" ? "motion-safe:animate-spin" : ""}`} />
          <span className="min-w-0 flex-1"><span className="sr-only">{stepStates[state]} · </span>{title}</span>
          {time && <span className="shrink-0 tabular-nums text-muted-foreground">{time}</span>}
        </li>;
      })}
    </ol>
  </Disclosure>;
}

/** Counts are derived from finished readings, never a timer. A grouped analysis has a single row. */
export function TakeoffReadingProgress({ readings, compact = false, projectId, onNavigate, controls, onResume, activityHref }: {
  readings: readonly ReadingLine[]; compact?: boolean; projectId?: string; onNavigate?: () => void;
  controls?: InterruptedControl[]; onResume?: (reading: ReadingRecovery) => void; activityHref?: string;
}) {
  if (!readings.length) return null;
  const ready = readings.filter(({ state }) => state === "review" || state === "sent").length;
  const failed = readings.filter(({ state }) => state === "failed").length;
  const running = readings.filter(({ state }) => state === "running");
  const otherPlansRunning = running.length > 0 || readings.some(r => r.state === "waiting");
  const current = running.length > 1 ? `${running.length} lectures en cours`
    : running.length === 1 && readings.length > 1 ? "1 lecture en cours" : running[0]?.label;
  const toReview = readings.some(({ state }) => state === "review");
  return <section aria-label="Progression du métré" className={compact
    ? "mx-2 min-w-0 border-t border-border-subtle py-2 text-xs"
    : "min-w-0 rounded-control border border-border-subtle p-4 text-left text-sm"}>
    {!(readings.length === 1 && (failed || readings[0].replaced)) && <div role="status" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span className="font-semibold text-foreground">
        {current || (failed ? "Lecture à vérifier" : readings.some(({ state }) => state === "waiting") ? "En attente"
          : toReview ? "Revue des quantités" : ready ? "Envoi effectué" : "Lecture arrêtée")}
      </span>
      {readings.length > 1 && <span className="text-muted-foreground tabular-nums">
        {ready} {ready > 1 ? "plans lus" : "plan lu"} sur {readings.length}{failed > 0 && ` · ${failed} en échec`}
      </span>}
    </div>}
    {readings.length > 1 && <div className="mt-2 flex gap-1" aria-hidden="true">
      {readings.map(({ state }, index) => <span key={index} className={`h-1 flex-1 rounded-full ${
        state === "review" || state === "sent" ? "bg-success" : state === "running" ? "bg-primary"
          : state === "failed" ? "bg-danger" : "bg-border"}`} />)}
    </div>}
    <ul className="mt-2 divide-y divide-border-subtle" aria-label="Avancement par plan">
      {readings.map((line, index) => {
        const { state, name, label, reason, steps, recovery, rereadJobId, reviewHref } = line;
        const partial = steps?.some(step => step.state === "partial");
        const Icon = partial ? CircleAlert : icons[state] ?? CircleDashed;
        return <li key={index} className="flex min-w-0 items-start gap-2 py-2">
          {state !== "failed" && <Icon aria-hidden="true" className={`size-4 shrink-0 ${partial ? "text-warning" : state === "running" ? "text-primary motion-safe:animate-spin"
            : state === "review" || state === "sent" ? "text-success" : "text-muted-foreground"}`} />}
          <div className="min-w-0 flex-1 wrap-anywhere">
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <span className="font-medium">{name || `Plan ${index + 1}`}</span>
              {state !== "failed" && label !== current && <span className="text-muted-foreground">{label}</span>}
            </div>
            {state === "failed" && <ReadingInterruption line={line} projectId={projectId} activityHref={activityHref}
              otherPlansRunning={otherPlansRunning}
              diagnostic={controls?.find(stop => stop.job === (recovery?.jobId ?? rereadJobId))}
              onNavigate={onNavigate} onResume={onResume} />}
            {state === "review" && reviewHref && <Link href={reviewHref} prefetch={false} onClick={onNavigate}
              className="inline-flex min-h-11 items-center font-semibold text-primary underline">Vérifier les quantités</Link>}
            {steps?.length ? <Steps key={state === "failed" ? "failed" : "progress"} steps={steps}
              expanded={state === "failed" ? !compact : readings.length === 1} /> : null}
            {state !== "failed" && reason && <p className="mt-2 leading-normal text-warning">{reason}</p>}
          </div>
        </li>;
      })}
    </ul>
    {toReview && (!compact || readings.length > 1 || !readings[0].reviewHref) &&
      <p className="mt-1 text-muted-foreground">Vérifiez les quantités avant de valider leur envoi au devis.</p>}
  </section>;
}
