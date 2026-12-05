"use client";

import type { TakeoffMetricsReliability } from "@/lib/takeoff/types";
import type {
  TakeoffPilotGoNoGo,
  TakeoffPilotGoNoGoCriterion,
  TakeoffMetricsPilotStatsPayload,
} from "@/lib/takeoff/pilot-metrics";

import { Badge } from "@/components/ui/badge";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";

import { formatPercent } from "./takeoff-metrics-formatters";

export function ReliabilityFigures({ data }: { data: TakeoffMetricsReliability }) {
  return (
    <KeyFigureGrid>
      <KeyFigure
        size="atelier"
        label="Timeouts"
        value={String(data.timedOutCount)}
        note={`sur ${data.totalRunMetrics} runs`}
        tone={data.timedOutCount > 0 ? "danger" : "default"}
      />
      <KeyFigure
        size="atelier"
        label="Budget dépassé"
        value={String(data.budgetExceededCount)}
        note={`sur ${data.totalRunMetrics} runs`}
        tone={data.budgetExceededCount > 0 ? "warning" : "default"}
      />
      <KeyFigure
        size="atelier"
        label="Relances réussies"
        value={data.retriedJobs > 0 ? `${formatPercent(data.retrySuccessRate)} %` : "-"}
        note={`${data.retriedThenCompleted}/${data.retriedJobs} relances`}
      />
    </KeyFigureGrid>
  );
}

export function PilotStatusBadge({
  killSwitchEnabled,
}: {
  killSwitchEnabled: boolean;
}) {
  return (
    <Badge variant={killSwitchEnabled ? "success" : "danger"}>
      {killSwitchEnabled ? "Pilote actif" : "Pilote coupé"}
    </Badge>
  );
}

/** The client pilot: its state, the switch that cuts it and the proxy its satisfaction is read from. */
export function PilotCard({ pilot }: { pilot: TakeoffMetricsPilotStatsPayload["pilot"] }) {
  return (
    <RegisterCard title="Pilote client" actions={<PilotStatusBadge killSwitchEnabled={pilot.killSwitchEnabled} />}>
      <p className="text-sm text-muted-foreground">État du pilote et définition partagée des signaux de décision.</p>
      <DefinitionList
        className="mt-4"
        items={[
          { term: "Interrupteur de sécurité", value: pilot.killSwitchFlagKey },
          { term: "Proxy de satisfaction", value: pilot.satisfactionLabel },
        ]}
      />
      <p className="mt-2 text-sm text-muted-foreground">{pilot.satisfactionDefinition}</p>
    </RegisterCard>
  );
}

const CRITERION_STATE: Record<TakeoffPilotGoNoGoCriterion["status"], { sign: StateSignKind; word: string }> = {
  pass: { sign: "validated", word: "OK" },
  inconclusive: { sign: "proposed", word: "Inconclusif" },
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
}: {
  data: TakeoffPilotGoNoGo;
}) {
  return (
    <RegisterCard
      title={
        <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
          Décision go/no-go
          <Badge variant={DECISION_VARIANT[data.status]}>{data.label}</Badge>
        </span>
      }
    >
      <p className="text-sm text-muted-foreground">{data.summary}</p>
      <div className="-mx-6 -mb-4 mt-4">
        <RegisterTableScroll label="Critères go/no-go">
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
                return (
                  <tr key={criterion.key}>
                    <td data-sticky="start" className="min-w-40 py-2 whitespace-normal">
                      <span className="font-medium">{criterion.label}</span>
                      {/* How to read the observed value (TI-681): under its label, never part of the decision. */}
                      {criterion.note ? <span className="block text-xs text-muted-foreground">{criterion.note}</span> : null}
                    </td>
                    <td className="py-2 whitespace-normal text-muted-foreground">{criterion.targetLabel}</td>
                    <td className="typo-data py-2 whitespace-normal">{criterion.actualLabel}</td>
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
