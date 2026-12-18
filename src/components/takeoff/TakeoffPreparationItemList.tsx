"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

import { ApplyItemTemplateDialog } from "@/components/takeoff/ApplyItemTemplateDialog";
import type { ProposalSelection } from "@/lib/takeoff/dossier-item-proposal";
import { DossierItemProposalForm } from "@/components/takeoff/DossierItemProposalForm";
import { Button } from "@/components/ui/button";
import { StateSign } from "@/components/ui/state-sign";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { ITEM_LIST_PREPARE_LABELS } from "@/lib/takeoff/item-list-prepare-labels";
import type { PreparationItemList } from "@/lib/takeoff/preparation-item-list-server";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

export function describePreparationItemList(state: PreparationItemList, automatic = false) {
  if (automatic) return "Métré automatique · Contrôle indépendant des écarts, oublis et doublons";
  return state.ready && state.current ? `${state.current.origin} · ${plural(state.current.itemCount, "poste", "postes")}` : "Liste de postes à choisir";
}

export function TakeoffPreparationItemList({ projectId, state, planSetId, selection, proposalHold, save, automatic, onChoose }: {
  projectId: string; state: PreparationItemList; planSetId?: string | null;
  selection: ProposalSelection; proposalHold: string | null; save?: () => void;
  automatic: boolean; onChoose?: (automatic: boolean) => void;
}) {
  const id = useId();
  const [proposing, setProposing] = useState(false);
  const { dpgf, current } = state;
  const dossier = <Link href={affaireSectionHref(projectId, "dossier")} className="text-primary underline underline-offset-2">Ouvrir le dossier</Link>;
  const dpgfState = dpgf.state === "usable" ? `${dpgf.filename} : sa liste est retenue au lancement.`
    : dpgf.state === "prepare" ? ITEM_LIST_PREPARE_LABELS[dpgf.reason]
    : dpgf.state === "empty" ? "La DPGF ne contient aucun poste exploitable."
    : dpgf.state === "choose" ? "Plusieurs DPGF dans le dossier : gardez-en une seule." : "Aucune DPGF dans le dossier.";
  const plansUnavailable = dpgf.state === "usable" ? "Une DPGF exploitable fournit déjà la liste."
    : !state.canWrite ? "Réservé à qui peut modifier la liste des postes de l’affaire."
    : "Aucun jeu de plans avec des fichiers.";
  const templateUnavailable = dpgf.state === "usable" ? "Une DPGF exploitable fournit déjà la liste."
    : "Réservé à qui peut modifier la liste des postes de l’affaire.";
  const listHref = `/dashboard/affaires/${projectId}/takeoff?postes=liste#postes-a-mesurer`;

  return <div className="takeoff-prep-items">
    {onChoose && <div role="radiogroup" aria-label="Méthode de métré" className="takeoff-prep-ways takeoff-prep-choices">
      <label className="takeoff-prep-choice">
        <input type="radio" name={id} checked={automatic} onChange={() => onChoose(true)} />
        <span><span className="font-medium">Métré automatique</span>
          <span className="takeoff-prep-choice-help block">L’IA identifie et mesure les ouvrages sans liste préalable. Une seconde lecture contrôle les écarts, oublis et doublons. Vous validez les quantités avant l’envoi au devis.</span>
        </span>
      </label>
      <label className="takeoff-prep-choice">
        <input type="radio" name={id} checked={!automatic} onChange={() => onChoose(false)} />
        <span><span className="font-medium">Utiliser une liste de postes</span>
          <span className="takeoff-prep-choice-help block">{current ? current.origin : "Appliquer un gabarit ou préparer une liste avant la mesure."}</span>
        </span>
      </label>
    </div>}
    {!automatic && <>
    <ul aria-label="Choisir les postes à mesurer" className="takeoff-prep-ways">
      {!onChoose && <li className="takeoff-prep-way">
        <div className="takeoff-prep-way-text">
          <span className="font-medium">Depuis la DPGF</span>
          <span className="takeoff-prep-choice-help">{dpgfState}{dpgf.state !== "usable" && <> {dossier}</>}</span>
        </div>
      </li>}
      <li className="takeoff-prep-way">
        <div className="takeoff-prep-way-text">
          <span className="font-medium">Proposée depuis les plans</span>
          <span className="takeoff-prep-choice-help">{state.canProposeFromPlans
            ? "Lecture préalable facultative. Vous vérifiez les postes proposés avant de lancer le métré." : plansUnavailable}</span>
        </div>
        {state.canProposeFromPlans && <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11"
          aria-expanded={proposing} aria-controls={`${id}-propose`} onClick={() => setProposing((open) => !open)}>
          Proposer depuis les plans
          <ChevronDown aria-hidden="true" className={cn("motion-safe:transition-transform motion-safe:duration-120", proposing && "rotate-180")} />
        </Button>}
        {state.canProposeFromPlans && <div id={`${id}-propose`} hidden={!proposing} className="takeoff-prep-way-form">
          <DossierItemProposalForm projectId={projectId} planSets={state.planSets} revision={state.revision}
            initialPlanSetId={planSetId ?? undefined} selection={selection} proposalHold={proposalHold} />
          {save && <Button type="button" variant="outline" size="sm" onClick={save}>Enregistrer la préparation</Button>}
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
        <Link href={listHref} className="text-primary underline underline-offset-2">Voir la liste</Link></> : "Choisissez les ouvrages à rechercher en appliquant un gabarit ou en validant une liste de postes."}
        {current && !state.ready && <span className="block text-warning">Cette liste ne couvre pas le périmètre actuel. Vérifiez les plans et validez une liste adaptée.</span>}</span>
    </p>
    </>}
  </div>;
}
