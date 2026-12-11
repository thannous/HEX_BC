"use client";
import { Button } from "@/components/ui/button";
import { MATERIALS } from "@/lib/takeoff/trade-keys";
import { formatHandFigure } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  pipeFeedbackText,
  type PipeActionWorkflow,
  type PipeFeedback,
} from "@/lib/assistant/pipe-proposal-contract";

export function PipeConversationResult({
  reading,
  open,
}: {
  reading: PipeFeedback;
  open(work: PipeActionWorkflow): boolean;
}) {
  if (!("selection" in reading))
    return (
      <p role="status" className="mx-2 text-sm">
        {pipeFeedbackText(reading.etat)}
      </p>
    );
  const see = (
    action: PipeActionWorkflow["command"]["action"],
    repere?: number,
  ) =>
    open({
      kind: "pipe_trace_action",
      sheet: reading.sheet,
      command: { selection: reading.selection, action, repere },
    });
  return (
    <section
      aria-label="Résultat du lecteur de plan"
      className="mx-2 grid gap-2 rounded-card border p-4 text-sm"
    >
      <strong>
        {reading.reseau} DN{reading.dn_lu} · page {reading.page}
      </strong>
      <p>
        {reading.dn_demande && reading.dn_demande !== reading.dn_lu
          ? `Vous cherchiez du DN${reading.dn_demande}. `
          : ""}
        Le plan indique DN{reading.dn_lu}
        {reading.materiau ? ` · ${MATERIALS[reading.materiau].label}` : ""}
        {reading.calorifuge_indique ? " avec calorifuge" : ""}.{" "}
        {reading.longueur_en_plan_m === null
          ? "Échelle à vérifier."
          : `${formatHandFigure(reading.longueur_en_plan_m)} m en plan.`}
      </p>
      {reading.choix_requis && (
        <p>Choisissez la branche sur le plan avant de retenir la quantité.</p>
      )}
      <div className="flex flex-wrap gap-1">
        {Array.from({ length: reading.reperes }, (_, i) => (
          <Button
            size="xs"
            variant="outline"
            key={i}
            onClick={() => see("repere", i + 1)}
          >
            Repère {i + 1}
          </Button>
        ))}
        <Button size="xs" variant="outline" onClick={() => see("troncon")}>
          Voir le tronçon
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={reading.choix_requis}
          onClick={() =>
            see(reading.etat === "propose" ? "application" : "retention")
          }
        >
          {reading.etat === "propose"
            ? `Choisir le poste DN${reading.dn_lu}`
            : reading.etat === "applique"
              ? "Retenir ce tracé"
              : "Voir la quantité retenue"}
        </Button>
      </div>
    </section>
  );
}
