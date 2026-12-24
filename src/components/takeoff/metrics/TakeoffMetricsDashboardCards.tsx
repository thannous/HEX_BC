"use client";

import { formatPercent } from "@/lib/format/fr";
import { plural } from "@/lib/text/plural";
import type { TakeoffMetricsReliability } from "@/lib/takeoff/types";
import type {
  TakeoffPilotGoNoGo,
  TakeoffPilotGoNoGoCriterion,
} from "@/lib/takeoff/pilot-metrics";

import { Badge } from "@/components/ui/badge";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";


export function ReliabilityFigures({ data }: { data: TakeoffMetricsReliability }) {
  return (
    <KeyFigureGrid>
      <KeyFigure
        label="Délais dépassés"
        value={String(data.timedOutCount)}
        note={`sur ${plural(data.totalRunMetrics, "passage")}`}
        tone={data.timedOutCount > 0 ? "danger" : "default"}
      />
      <KeyFigure
        label="Budget dépassé"
        value={String(data.budgetExceededCount)}
        note={`sur ${plural(data.totalRunMetrics, "passage")}`}
        tone={data.budgetExceededCount > 0 ? "warning" : "default"}
      />
      <KeyFigure
        label="Relances réussies"
        value={data.retriedJobs > 0 ? formatPercent(data.retrySuccessRate) : "—"}
        note={`${data.retriedThenCompleted}/${data.retriedJobs} relances`}
      />
    </KeyFigureGrid>
  );
}

/** Whether the client pilot runs, beside the page's title. */
export function PilotStatusBadge({ killSwitchEnabled }: { killSwitchEnabled: boolean }) {
  return (
    <Badge variant={killSwitchEnabled ? "success" : "danger"}>
      {killSwitchEnabled ? "Pilote actif" : "Pilote coupé"}
    </Badge>
  );
}

const CRITERION_STATE: Record<TakeoffPilotGoNoGoCriterion["status"], { sign: StateSignKind; word: string }> = {
  pass: { sign: "validated", word: "OK" },
  inconclusive: { sign: "proposed", word: "À compléter" },
  fail: { sign: "blocking", word: "Hors cible" },
};

const DECISION_VARIANT: Record<TakeoffPilotGoNoGo["status"], "success" | "warning" | "danger"> = {
  go: "success",
  watch: "warning",
  inconclusive: "warning",
  no_go: "danger",
};

export function PilotDecisionCard({
  data,
  satisfactionDefinition,
}: {
  data: TakeoffPilotGoNoGo;
  /** What the satisfaction counts, said under its criterion. */
  satisfactionDefinition: string;
}) {
  return (
    // The decision beside the title, not inside it: the heading names the card, the badge says where it stands.
    <RegisterCard title="Décision du pilote" actions={<Badge variant={DECISION_VARIANT[data.status]}>{data.label}</Badge>}>
      <p className="text-sm text-muted-foreground">{data.summary}</p>
      <div className="-mx-6 -mb-4 mt-4">
        <RegisterTableScroll label="Critères de décision">
          <table className="register-table min-w-[34rem]" data-register="synthese">
            <thead>
              <tr>
                <th scope="col" data-sticky="start">Critère</th>
                <th scope="col">Cible</th>
                <th scope="col">Observé</th>
                <th scope="col">Statut</th>
              </tr>
            </thead>
            <tbody>
              {data.criteria.map((criterion) => {
                const state = CRITERION_STATE[criterion.status];
                const note = criterion.key === "satisfaction" ? satisfactionDefinition : criterion.note;
                return (
                  <tr key={criterion.key}>
                    <td data-sticky="start" className="min-w-40 py-2 whitespace-normal">
                      <span className="font-medium">{criterion.label}</span>
                      {/* How to read the observed value (TI-681): under its label, never part of the decision. */}
                      {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
                    </td>
                    <td className="py-2 whitespace-normal text-muted-foreground">{criterion.targetLabel}</td>
                    <td className="typo-data py-2 whitespace-normal">{criterion.actualLabel === "-" ? "—" : criterion.actualLabel}</td>
                    <td>
                      <span className="inline-flex items-center gap-2 whitespace-nowrap">
                        <StateSign kind={state.sign} />
                        {state.word}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </RegisterTableScroll>
      </div>
    </RegisterCard>
  );
}
