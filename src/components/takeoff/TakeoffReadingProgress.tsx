import Link from "next/link";
import { recoveryLabel } from "@/lib/takeoff/reading-recovery";
import { CircleAlert, CircleCheck, CircleDashed, Clock3, LoaderCircle, Send, Square } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";

import type { ReadingLine, ReadingStep } from "@/lib/takeoff/reading-progress";

const icons = { waiting: Clock3, running: LoaderCircle, review: CircleCheck, sent: Send, failed: CircleAlert, stopped: Square };

const stepIcons = { done: CircleCheck, current: LoaderCircle, stopped: CircleAlert, next: CircleDashed };
const stepStates = { done: "Terminé", current: "En cours", stopped: "Interrompu", next: "À venir" };

function Steps({ steps, expanded }: { steps: ReadingStep[]; expanded: boolean }) {
  return <Disclosure label="Détail des étapes" defaultOpen={expanded} className="mt-1">
    <ol className="mt-1 space-y-2" aria-label="Étapes du plan">
      {steps.map(({ state, title, time }, index) => {
        const Icon = stepIcons[state];
        return <li key={index} aria-current={state === "current" ? "step" : undefined}
          className={`flex items-start gap-2 leading-normal ${state === "current" ? "font-semibold text-primary"
            : state === "stopped" ? "font-semibold text-danger" : state === "next" ? "text-muted-foreground" : ""}`}>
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
export function TakeoffReadingProgress({ readings, compact = false, projectId, onNavigate }: {
  readings: readonly ReadingLine[]; compact?: boolean; projectId?: string; onNavigate?: () => void;
}) {
  if (!readings.length) return null;
  const ready = readings.filter(({ state }) => state === "review" || state === "sent").length;
  const failed = readings.filter(({ state }) => state === "failed").length;
  const running = readings.filter(({ state }) => state === "running");
  const current = running.length > 1 ? `${running.length} lectures en cours`
    : running.length === 1 && readings.length > 1 ? "1 lecture en cours" : running[0]?.label;
  const toReview = readings.some(({ state }) => state === "review");
  return <section aria-label="Progression du métré" className={compact
    ? "mx-2 min-w-0 border-t border-border-subtle py-2 text-xs"
    : "min-w-0 rounded-control border border-border-subtle p-4 text-left text-sm"}>
    <div role="status" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span className="font-semibold text-foreground">
        {current || (failed ? "Lecture à vérifier" : readings.some(({ state }) => state === "waiting") ? "En attente"
          : toReview ? "Revue des quantités" : ready ? "Envoi effectué" : "Lecture arrêtée")}
      </span>
      {readings.length > 1 && <span className="text-muted-foreground tabular-nums">
        {ready} {ready > 1 ? "plans lus" : "plan lu"} sur {readings.length}{failed > 0 && ` · ${failed} en échec`}
      </span>}
    </div>
    {readings.length > 1 && <div className="mt-2 flex gap-1" aria-hidden="true">
      {readings.map(({ state }, index) => <span key={index} className={`h-1 flex-1 rounded-full ${
        state === "review" || state === "sent" ? "bg-success" : state === "running" ? "bg-primary"
          : state === "failed" ? "bg-danger" : "bg-border"}`} />)}
    </div>}
    <ul className="mt-2 divide-y divide-border-subtle" aria-label="Avancement par plan">
      {readings.map(({ state, name, label, reason, steps, recovery, rereadJobId }, index) => {
        const Icon = icons[state] ?? CircleDashed;
        return <li key={index} className="flex min-w-0 items-start gap-2 py-2">
          <Icon aria-hidden="true" className={`size-4 shrink-0 ${state === "running" ? "text-primary motion-safe:animate-spin"
            : state === "failed" ? "text-danger" : state === "review" || state === "sent" ? "text-success" : "text-muted-foreground"}`} />
          <div className="min-w-0 flex-1 wrap-anywhere">
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <span className="font-medium">{name || `Plan ${index + 1}`}</span>
              {label !== current && <span className="text-muted-foreground">{label}</span>}
            </div>
            {steps?.length ? <Steps key={state === "failed" ? "failed" : "progress"} steps={steps}
              expanded={readings.length === 1 || state === "failed"} /> : null}
            {reason && <p className="mt-2 leading-normal text-warning">{reason}</p>}
            {projectId && state === "failed" && (recovery || rereadJobId) && (
              <div className="mt-2 border-t border-border-subtle pt-2">
                <p className="text-muted-foreground">{recovery
                  ? "Les lectures PDF enregistrées seront réutilisées après vérification du plan."
                  : "Aucune reprise partielle disponible. Une nouvelle lecture recommencera au début."}</p>
                <Link prefetch={false} onClick={onNavigate} className="inline-flex min-h-9 items-center font-semibold text-primary underline"
                  href={`/dashboard/affaires/${projectId}/takeoff?relirePlan=${recovery?.jobId ?? rereadJobId}${recovery ? "&reprendre=1" : ""}`}>
                  {recovery ? recoveryLabel(recovery) : "Relire ce plan"}
                </Link>
              </div>
            )}
          </div>
        </li>;
      })}
    </ul>
    {toReview && <p className="mt-1 text-muted-foreground">Vérifiez les quantités avant de valider leur envoi au devis.</p>}
  </section>;
}
