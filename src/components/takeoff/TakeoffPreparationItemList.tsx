"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

import { ApplyItemTemplateDialog } from "@/components/takeoff/ApplyItemTemplateDialog";
import { DossierItemProposalForm } from "@/components/takeoff/DossierItemProposalForm";
import { Button } from "@/components/ui/button";
import { StateSign } from "@/components/ui/state-sign";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { ITEM_LIST_PREPARE_LABELS } from "@/lib/takeoff/item-list-prepare-labels";
import type { PreparationItemList } from "@/lib/takeoff/preparation-item-list-server";
import { cn } from "@/lib/utils";

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/** « DPGF devis.xlsx · 42 postes », or « À choisir »: the list a launch would read, for the recap. */
export function describePreparationItemList(state: PreparationItemList) {
  return state.ready && state.current ? `${state.current.origin} · ${plural(state.current.itemCount, "poste", "postes")}` : "À choisir";
}

/**
 * « Postes à mesurer » of the preparation: the list the reading looks for on each plan, without which the takeoff does
 * not start. Three ways to set it: the dossier's DPGF (prepared in the dossier, recorded once usable), a proposal read
 * from the plans (one call to the AI chosen in Mon profil, its ChatGPT plan or its own OpenAI key, validated before it is
 * kept), or a template (no AI call). Each embeds the list card's
 * own flow; once one is applied, the list is read again (useRefreshItemList) and the step says the list retained.
 */
export function TakeoffPreparationItemList({ projectId, state, planSetId }: {
  projectId: string; state: PreparationItemList; planSetId?: string | null;
}) {
  const id = useId();
  const [proposing, setProposing] = useState(false);
  const { dpgf, current } = state;
  const dossier = <Link href={affaireSectionHref(projectId, "dossier")} className="text-primary underline underline-offset-2">Ouvrir le dossier</Link>;
  const dpgfState = dpgf.state === "usable" ? `${dpgf.filename} : sa liste est retenue au lancement.`
    : dpgf.state === "prepare" ? ITEM_LIST_PREPARE_LABELS[dpgf.reason]
    : dpgf.state === "choose" ? "Plusieurs DPGF dans le dossier : gardez-en une seule." : "Aucune DPGF dans le dossier.";
  const plansUnavailable = dpgf.state === "usable" ? "Une DPGF exploitable fournit déjà la liste."
    : !state.canWrite ? "Réservé à qui peut modifier la liste des postes de l’affaire."
    : "Aucun jeu de plans avec des fichiers.";
  const templateUnavailable = dpgf.state === "usable" ? "Une DPGF exploitable fournit déjà la liste."
    : "Réservé à qui peut modifier la liste des postes de l’affaire.";
  const listHref = `/dashboard/affaires/${projectId}/takeoff?postes=liste#postes-a-mesurer`;

  return <div className="takeoff-prep-items">
    <p className="takeoff-prep-note">La liste des postes que la lecture cherche sur chaque plan. Sans elle, le métré ne démarre pas.</p>
    <ul aria-label="Choisir les postes à mesurer" className="takeoff-prep-ways">
      <li className="takeoff-prep-way">
        <div className="takeoff-prep-way-text">
          <span className="font-medium">Depuis la DPGF</span>
          <span className="takeoff-prep-choice-help">{dpgfState}{dpgf.state !== "usable" && <> {dossier}</>}</span>
        </div>
      </li>
      <li className="takeoff-prep-way">
        <div className="takeoff-prep-way-text">
          <span className="font-medium">Proposée depuis les plans</span>
          <span className="takeoff-prep-choice-help">{state.canProposeFromPlans
            ? "Une lecture des plans par l’IA de votre profil propose les postes ; vous validez ceux à garder." : plansUnavailable}</span>
        </div>
        {state.canProposeFromPlans && <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11"
          aria-expanded={proposing} aria-controls={`${id}-propose`} onClick={() => setProposing((open) => !open)}>
          Proposer depuis les plans
          <ChevronDown aria-hidden="true" className={cn("motion-safe:transition-transform motion-safe:duration-120", proposing && "rotate-180")} />
        </Button>}
        {state.canProposeFromPlans && <div id={`${id}-propose`} hidden={!proposing} className="takeoff-prep-way-form">
          <DossierItemProposalForm projectId={projectId} planSets={state.planSets} revision={state.revision}
            initialPlanSetId={state.planSets.some(({ id: planSet }) => planSet === planSetId) ? planSetId ?? undefined : undefined} />
        </div>}
      </li>
      <li className="takeoff-prep-way">
        <div className="takeoff-prep-way-text">
          <span className="font-medium">Un gabarit</span>
          <span className="takeoff-prep-choice-help">{state.templateOptions !== undefined
            ? "Les postes d’un gabarit de l’entreprise ou des vôtres, sans appel à l’IA." : templateUnavailable}</span>
        </div>
        {state.templateOptions !== undefined && <ApplyItemTemplateDialog projectId={projectId} options={state.templateOptions}
          unavailable={state.templateOptionsUnavailable} />}
      </li>
    </ul>
    <p className="takeoff-prep-sign-line">
      <StateSign kind={state.ready ? "validated" : "blocking"} />
      <span>{current ? <>Liste retenue : {current.origin} · {plural(current.itemCount, "poste", "postes")} · {" "}
        <Link href={listHref} className="text-primary underline underline-offset-2">Voir la liste</Link></> : "Liste retenue : à choisir"}
        {current && !state.ready && <span className="block text-warning">Elle ne vaut pas pour les plans à lire : choisissez-en une pour eux.</span>}</span>
    </p>
  </div>;
}
