"use client";

import Link from "next/link";
import { useState } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { canRetain, proposeInstruction, selectEffects, updatesInstruction, type DecisionReview } from "@/lib/affaires/brief-decisions";
import { buildAffaireRegisterSectionHref } from "@/lib/affaires/register";
import { scopeInstructionPassage } from "@/lib/takeoff/plan-reading-passages";
import type { ScopeInstruction } from "@/lib/affaires/scope-instruction";

const labels = {
  scope: "Périmètre", takeoff: "Métré", estimate: "Chiffrage",
  submission: "Remise", record: "Pour mémoire",
};

export function BriefDecisions({ review, projectId, current, remaining, pending, readOnly, onEditingChange, onSave }: {
  review: DecisionReview;
  projectId: string;
  current?: ScopeInstruction;
  remaining?: number;
  pending: boolean;
  readOnly: boolean;
  onEditingChange?: (active: boolean) => void;
  onSave: (ids: string[], instruction?: ScopeInstruction) => void;
}) {
  const [ids, setIds] = useState(review.accepted ?? []);
  const [edited, setEdited] = useState<string>();
  const selected = selectEffects(review, ids) ?? [];
  const technical = selected.some(updatesInstruction);
  const proposed = proposeInstruction(current?.text ?? "", selected);
  const instruction = edited ?? proposed;
  const blocked = technical && (!instruction.trim() || instruction.trim().length > 900 || !scopeInstructionPassage(instruction.trim()));
  const [revising, setRevising] = useState(false);
  const saved = review.accepted !== undefined && !revising;
  const conflicts = review.items.filter(item => item.conflict).length;
  const manual = review.method === "manual";
  const count = review.items.length;
  return (
    <Disclosure className="brief-section-card my-3" defaultOpen={!saved} label={
      <span className="text-sm font-semibold">
        {manual ? "Décisions à relire sans synthèse IA" : "Ce que l’IA a compris de vos décisions"}
        {" · "}{count} {count > 1 ? "points" : "point"}
        {saved && <> · {review.accepted?.length} {review.accepted?.length === 1 ? "proposition retenue" : "propositions retenues"}</>}
        {!!conflicts && <> · {conflicts} à clarifier</>}
      </span>
    }>
      <p className="mt-2 text-sm">
        {manual ? "Les réponses du registre sont conservées. Vérifiez la consigne manuellement."
          : "Seules les propositions cochées seront reprises. Les prix et les quantités restent inchangés."}
        {" "}Un point écarté ou contradictoire reste au registre.
      </p>
      {Boolean(remaining) && <p className="mt-1 text-sm">
        <Link prefetch={false} className="text-primary underline" href={buildAffaireRegisterSectionHref({ projectId })}>
          {remaining} {remaining === 1 ? "point reste ouvert" : "points restent ouverts"} dans le registre
        </Link>. Les réponses en attente ne sont pas retenues.
      </p>}
      <ul className="divide-y text-sm">
        {review.items.map(item => (
          <li className="grid gap-1 py-3" key={item.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <strong>{item.status === "rejected" ? "Écarté" : item.conflict ? "À clarifier" : labels[item.target]}</strong>
              <Link prefetch={false} className="text-primary underline"
                href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: item.id })}>Voir dans le registre</Link>
            </div>
            <p>{item.subject}</p>
            <p><strong>Votre motif</strong> · {item.reason}</p>
            {!manual && <p><strong>Interprétation</strong> · {item.effect}</p>}
            {item.conflict && <p className="font-medium text-danger">À clarifier · {item.conflict}</p>}
            {canRetain(item) && (saved || readOnly
              ? <p>{review.accepted?.includes(item.id) ? "Retenu" : saved ? "Non retenu" : "En attente de validation"}</p>
              : <label className="flex items-center gap-2 font-medium">
                  <input type="checkbox" checked={ids.includes(item.id)} disabled={pending || (edited !== undefined && updatesInstruction(item))}
                    onChange={event => setIds(event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))} />
                  {updatesInstruction(item) ? "Ajouter à ma consigne de chiffrage" : "Rappeler à l’étape " + labels[item.target]}
                </label>)}
          </li>
        ))}
      </ul>
      {saved && !readOnly && review.items.some(canRetain) && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => { setRevising(true); onEditingChange?.(true); }}>Revoir ma sélection</Button>
      )}
      {revising && current?.text && <p className="text-sm">Les textes déjà enregistrés restent dans la consigne. Modifiez la consigne pour les retirer.</p>}
      {!saved && current?.text && <p className="whitespace-pre-wrap text-sm"><strong>Consigne actuelle</strong>{"\n"}{current.text}</p>}
      {!saved && !readOnly && <div className="mt-3 grid justify-items-start gap-2">
        {technical && <>
          <label className="grid w-full gap-1 text-sm font-medium">
            Consigne après validation · {instruction.trim().length} / 900
            <Textarea rows={5} value={instruction} disabled={pending} onChange={event => setEdited(event.target.value)} />
          </label>
          {edited !== undefined && <Button variant="outline" size="sm" onClick={() => setEdited(undefined)} disabled={pending}>
            Annuler mes retouches et revoir la sélection
          </Button>}
          {blocked && <p role="alert" className="text-sm text-danger">Précisez le périmètre en 900 caractères maximum, sans prix ni quantité.</p>}
        </>}
        {revising && <Button variant="outline" size="sm" disabled={pending} onClick={() => {
          setRevising(false);
          setIds(review.accepted ?? []);
          setEdited(undefined);
          onEditingChange?.(false);
        }}>Annuler la révision</Button>}
        <Button size="sm" disabled={pending || blocked} onClick={() => onSave(ids,
          technical ? { text: instruction.trim(), mode: current?.mode ?? "areas" } : undefined)}>
          {ids.length ? "Appliquer ma sélection au brief" : "Conserver le brief sans ajout"}
        </Button>
      </div>}
    </Disclosure>
  );
}

// These reminders are local to the affaire shell. No dependency from one business module to another.
export function DecisionGuidance({ review, section }: { review: DecisionReview; section: string }) {
  const applicable = selectEffects(review, review.accepted ?? [])?.filter(item =>
    item.target === section && (section === "submission" || section === "estimate"));
  if (!applicable?.length) return null;
  return (
    <section className="brief-section-card mb-3 text-sm">
      <strong>Décisions du brief · {section === "estimate" ? "Chiffrage" : "Remise"}</strong>
      <ul className="list-disc ps-4">{applicable.map(item => <li key={item.id}>{item.effect}</li>)}</ul>
    </section>
  );
}
