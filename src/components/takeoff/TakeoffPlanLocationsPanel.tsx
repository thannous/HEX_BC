"use client";

import { useId, useState } from "react";
import useSWR from "swr";

import { TakeoffPlanLocationDialog, TakeoffPlanLocationSummary } from "@/components/takeoff/TakeoffPlanLocationDialog";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { fetchTakeoffJobPlanLocations } from "@/lib/takeoff/plan-location-client";
import type { TakeoffJobPlanLocation } from "@/lib/takeoff/plan-location-contracts";

import "./review/takeoff-review-register.css";

const STATUS_NOTES: Record<TakeoffJobPlanLocation["status"], string | null> = {
  current: null,
  changed: "Le plan a changé depuis cette analyse : son cartouche n’est pas relu ici, et une correction s’appliquera à sa version actuelle, pas à celle lue ici.",
  unavailable: "Le plan lu par cette analyse n’est plus disponible : son cartouche n’est pas relu, et sa localisation ne peut plus être corrigée d’ici.",
};
const REPLACED_NOTE = "Ce plan a été remplacé dans le dossier depuis cette analyse : son cartouche n’est pas relu ici. « Corriger » ouvre sa "
  + "copie actuelle ; une correction ne s’applique ici que si son contenu est celui que l’analyse a lu.";
// A plan retained for this analysis that it has not read (it waits, runs, failed or was stopped): its location is its
// title block's, and the review has no result of it.
const SELECTED_NOTE = "Plan retenu pour cette analyse, qui ne l’a pas encore lu : la revue n’en a aucun résultat.";
const READING_NOTES: Record<NonNullable<TakeoffJobPlanLocation["reading_issue"]>, string | null> = {
  not_current: null,
  budget: "Cartouche non lu : la limite de lecture de cette revue est atteinte. Ouvrez le plan pour le lire.",
  unreadable: "Le PDF n’a pas pu être lu : seul son nom l’a été.",
};

/**
 * The building and the level of each plan this analysis read, at the revision it read, with a link to the same form
 * as the plan centre. Read on demand: it reads every plan's bytes. Descriptive: the review's lines and the sending
 * do not use it yet.
 */
export function TakeoffPlanLocationsPanel({ jobId }: { jobId: string }) {
  const regionId = useId();
  const [open, setOpen] = useState(false);
  const { data, error, isLoading, mutate } = useSWR(open ? `takeoff-job-plan-locations:${jobId}` : null,
    () => fetchTakeoffJobPlanLocations(jobId), { revalidateOnFocus: false, shouldRetryOnError: false });
  const [editing, setEditing] = useState<TakeoffJobPlanLocation | null>(null);

  const planCount = data?.plans.length ?? 0;

  return (
    <section className="review-card mt-6" data-testid="takeoff-plan-locations" aria-labelledby={`${regionId}-title`}>
      <div className="review-card-heading">
        <h2 id={`${regionId}-title`}>Bâtiment et niveau des plans</h2>
        <span className="review-card-fact">
          {planCount ? <span><span className="typo-data text-foreground">{planCount}</span> plan{planCount > 1 ? "s" : ""}</span> : null}
          <Button type="button" variant="outline" size="sm" aria-expanded={open} aria-controls={regionId}
            aria-label={`${open ? "Masquer" : "Afficher"} le bâtiment et le niveau des plans`}
            onClick={() => setOpen((current) => !current)}>
            {open ? "Masquer" : "Afficher"}
          </Button>
        </span>
      </div>
      <p className="review-note">
        Pour chaque plan de cette analyse, la localisation lue sur le plan ou corrigée par un opérateur. Les pages gardent leur
        propre localisation dans la revue.
      </p>
      {open ? <div id={regionId} className="grid gap-4">
      {isLoading && !data ? <p className="review-note" role="status">Lecture des cartouches…</p> : null}
      {error && !data ? (
        <p role="alert" className="review-state text-sm">
          <StateSign kind="proposed" />
          {userErrorMessage(error, "Impossible de lire la localisation des plans.")}
        </p>
      ) : null}
      {data && !data.plans.length ? (
        <p className="review-note">
          {data.preparation === "unreadable" ? "La préparation de cette analyse n’a pas pu être relue : aucune version de plan n’est attestée."
            : data.without_preparation ? "Cette analyse ancienne n’atteste aucune version de plan." : "Cette analyse n’a lu aucun plan du dossier."}
        </p>
      ) : null}
      {data?.plans.length ? (
        <ul className="review-sections border-t border-border-subtle pt-4">
          {data.plans.map((plan) => {
            const note = plan.replacement ? REPLACED_NOTE
              : [plan.read_state === "selected" ? SELECTED_NOTE : null, STATUS_NOTES[plan.status],
                plan.reading_issue ? READING_NOTES[plan.reading_issue] : null].filter(Boolean).join(" ");
            const editable = data.can_edit && plan.plan_set_id && (plan.status !== "unavailable" || plan.replacement);
            return (
              <li key={plan.plan_file_id} className="grid gap-2" data-testid="takeoff-plan-location">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <p className="flex min-w-0 flex-1 items-baseline gap-2">
                    <OneLine className="font-medium text-foreground">{plan.document_name}</OneLine>
                    <span className="typo-data shrink-0 text-muted-foreground">
                      {plan.pages.length ? `pages ${plan.pages.join(", ")}` : "toutes les pages"}
                    </span>
                  </p>
                  {editable ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(plan)}
                      aria-label={`Corriger le bâtiment et le niveau de ${plan.document_name}`}>
                      Corriger
                    </Button>
                  ) : null}
                </div>
                <TakeoffPlanLocationSummary location={plan.location} annotation={plan.annotation} carryOver={plan.carry_over} />
                {note ? <p className="review-note">{note}</p> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      </div> : null}
      {editing?.plan_set_id ? (
        <TakeoffPlanLocationDialog setId={editing.replacement?.plan_set_id ?? editing.plan_set_id}
          fileId={editing.replacement?.plan_file_id ?? editing.plan_file_id} documentName={editing.document_name}
          open onOpenChange={(open) => { if (!open) setEditing(null); }} onSaved={() => { void mutate(); }} />
      ) : null}
    </section>
  );
}
