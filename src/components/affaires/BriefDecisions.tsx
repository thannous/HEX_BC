"use client";

import Link from "next/link";
import { useState } from "react";
import {
  ArrowRight, ArrowUpRight, BookOpen, Calculator, ChevronRight, CircleHelp,
  History, LockKeyhole, MessagesSquare, Send,
} from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  canRetain, proposeInstruction, selectEffects, updatesInstruction, type DecisionItem, type DecisionReview,
} from "@/lib/affaires/brief-decisions";
import { buildAffaireRegisterSectionHref, type BriefRegisterPoint } from "@/lib/affaires/register";
import { plural } from "@/lib/text/plural";
import { scopeInstructionPassage } from "@/lib/takeoff/plan-reading-passages";
import type { ScopeInstruction } from "@/lib/affaires/scope-instruction";
import "./BriefDecisions.css";

const labels = {
  scope: "Périmètre", takeoff: "Métré", estimate: "Chiffrage",
  submission: "Remise", record: "Pour mémoire",
};

export function ReadBriefInstruction({ text }: { text: string }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="lg" />}>
        <BookOpen aria-hidden /> Lire la consigne
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Consigne de chiffrage actuelle</DialogTitle>
        <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
      </DialogContent>
    </Dialog>
  );
}

function DecisionReason({ item, projectId, showEffect = false }: {
  item: DecisionItem; projectId: string; showEffect?: boolean;
}) {
  return (
    <div className="grid gap-1 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">{item.subject}</p>
      <p><strong>{item.status === "rejected" ? "Point écarté" : "Votre motif"}</strong> - {item.reason}</p>
      {showEffect && <p><strong>Interprétation</strong> - {item.effect}</p>}
      <Link prefetch={false} className="w-fit text-primary underline"
        href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: item.id })}>
        Voir dans le registre
      </Link>
    </div>
  );
}

function Reminders({ items, selected, pending, projectId, onChange }: {
  items: DecisionItem[]; selected: string[]; pending: boolean; projectId: string;
  onChange: (selection: string[]) => void;
}) {
  const [reasons, setReasons] = useState(false);
  const all = items.every(item => selected.includes(item.id));
  const otherIds = selected.filter(id => !items.some(item => item.id === id));
  return (
    <section className="brief-choices">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3>{plural(items.length, "rappel facultatif", "rappels facultatifs")}</h3>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button variant="link" aria-expanded={reasons} onClick={() => setReasons(!reasons)}>
            {reasons ? "Masquer les motifs" : "Voir les motifs"}
          </Button>
          {items.length > 1 && <Button variant="outline" disabled={pending}
            onClick={() => onChange(all ? otherIds : [...otherIds, ...items.map(item => item.id)])}>
            {all ? "Tout désélectionner" : "Tout sélectionner"}
          </Button>}
        </div>
      </div>
      <div className="brief-reminder-groups">
        {(["estimate", "submission"] as const).map(target => {
          const group = items.filter(item => item.target === target);
          if (!group.length) return null;
          const Icon = target === "estimate" ? Calculator : Send;
          return (
            <fieldset key={target}>
              <legend><Icon aria-hidden />{labels[target]}</legend>
              {group.map(item => (
                <div className="brief-reminder" key={item.id}>
                  <label>
                    <input type="checkbox" checked={selected.includes(item.id)} disabled={pending}
                      onChange={event => onChange(event.target.checked
                        ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
                    <span><span className="sr-only">{"Rappeler à l'étape "}{labels[target]} - </span>{item.effect}</span>
                  </label>
                  {reasons && <DecisionReason item={item} projectId={projectId} />}
                </div>
              ))}
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}

export function BriefDecisions({ review, projectId, current, remaining = [], pending, readOnly, onEditingChange, onSave }: {
  review: DecisionReview;
  projectId: string;
  current?: ScopeInstruction;
  remaining?: BriefRegisterPoint[];
  pending: boolean;
  readOnly: boolean;
  onEditingChange?: (active: boolean) => void;
  onSave: (ids: string[], instruction?: ScopeInstruction) => void;
}) {
  const [ids, setIds] = useState(review.accepted ?? []);
  const [edited, setEdited] = useState<string>();
  const [revising, setRevising] = useState(false);
  const saved = review.accepted !== undefined && !revising;
  const manual = review.method === "manual";
  const choices = review.items.filter(canRetain);
  const reminders = choices.filter(item => !updatesInstruction(item));
  const additions = choices.filter(updatesInstruction);
  const conflicts = review.items.filter(item => item.conflict);
  const history = review.items.filter(item => !item.conflict && !canRetain(item));
  const selected = selectEffects(review, ids) ?? [];
  const technical = selected.some(updatesInstruction);
  const instruction = edited ?? proposeInstruction(current?.text ?? "", selected);
  const blocked = technical && (!instruction.trim() || instruction.trim().length > 900 || !scopeInstructionPassage(instruction.trim()));
  const onlyReminders = reminders.length > 0 && !additions.length;
  const action = onlyReminders
    ? ids.length ? "Continuer avec " + plural(ids.length, "rappel") : "Continuer sans rappel"
    : ids.length ? "Appliquer ma sélection au brief" : "Conserver le brief sans ajout";

  return (
    <div className="brief-decisions">
      <Disclosure className="brief-decisions-panel" folds={review.accepted !== undefined} label={
        <span className="font-semibold">
          {manual ? "Décisions relues sans synthèse IA" : "Ce que l'IA a compris de vos décisions"}
          {saved && <> - {plural(review.accepted?.length ?? 0, "proposition retenue", "propositions retenues")}</>}
          {!!conflicts.length && <> - {conflicts.length} à clarifier</>}
        </span>
      }>
        {conflicts.map(item => (
          <div className="brief-clarification" key={item.id}>
            <CircleHelp className="mt-1 size-5 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <strong className="text-sm">À clarifier</strong>
              <p className="mt-1 font-semibold text-foreground">{item.conflict}</p>
              <details className="mt-1 text-sm">
                <summary className="w-fit cursor-pointer">Voir ma réponse</summary>
                <DecisionReason item={item} projectId={projectId} showEffect={!manual} />
              </details>
            </div>
            <Link prefetch={false} className={buttonVariants({ variant: "outline", size: "lg" })}
              href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: item.id })}>
              {readOnly ? "Voir dans le registre" : "Préciser ma réponse"}
              {conflicts.length > 1 && <span className="sr-only"> - {item.subject}</span>}
              <ChevronRight aria-hidden />
            </Link>
          </div>
        ))}
        {manual && <p className="brief-choices text-sm">
          <strong>Décisions à relire sans synthèse IA</strong><br />
          {"Les réponses n'ont pas été analysées. Vérifiez la consigne avant de continuer."}
        </p>}
        {saved || readOnly ? (
          choices.length > 0 && <ul className="brief-choices divide-y text-sm">
            {choices.map(item => (
              <li key={item.id} className="grid gap-1 py-2">
                <strong>{labels[item.target]} - {saved ? ids.includes(item.id) ? "Retenu" : "Non retenu" : "En attente de validation"}</strong>
                <p>{item.effect}</p>
                <details>
                  <summary className="w-fit cursor-pointer text-primary">Voir le motif</summary>
                  <DecisionReason item={item} projectId={projectId} />
                </details>
              </li>
            ))}
          </ul>
        ) : <>
          {additions.length > 0 && <section className="brief-choices">
            <h3>Consigne de chiffrage</h3>
            {additions.map(item => (
              <div key={item.id} className="brief-reminder">
                <label>
                  <input type="checkbox" checked={ids.includes(item.id)} disabled={pending || edited !== undefined}
                    onChange={event => setIds(event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))} />
                  <span><span className="sr-only">Ajouter à ma consigne de chiffrage - {labels[item.target]} - </span>{item.effect}</span>
                </label>
                <DecisionReason item={item} projectId={projectId} />
              </div>
            ))}
            {revising && current?.text && <p className="text-sm">Pour retirer un texte enregistré, modifiez la consigne.</p>}
            {technical && <div className="mt-4 grid justify-items-start gap-2">
              <label className="grid w-full gap-1 text-sm font-medium">
                Consigne après validation - {instruction.trim().length} / 900
                <Textarea rows={5} value={instruction} disabled={pending} onChange={event => setEdited(event.target.value)} />
              </label>
              {edited !== undefined && <Button variant="outline" size="sm" onClick={() => setEdited(undefined)} disabled={pending}>
                Annuler mes retouches et revoir la sélection
              </Button>}
              {blocked && <p role="alert" className="text-sm text-danger">Précisez le périmètre en 900 caractères maximum, sans prix ni quantité.</p>}
            </div>}
          </section>}
          {reminders.length > 0 && <Reminders items={reminders} selected={ids} pending={pending} projectId={projectId} onChange={setIds} />}
        </>}
        {manual && <ul className="brief-choices divide-y">
          {history.map(item => <li key={item.id} className="py-2"><DecisionReason item={item} projectId={projectId} /></li>)}
        </ul>}
        {!readOnly && (!saved || choices.length > 0) && <div className="brief-decision-actions">
          {saved ? <Button variant="outline" disabled={pending} onClick={() => { setRevising(true); onEditingChange?.(true); }}>
            Revoir ma sélection
          </Button> : <>
            <span className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <LockKeyhole aria-hidden className="size-4 shrink-0" />
              {technical ? "Prix et quantités inchangés" : "Consigne, prix et quantités inchangés"}
            </span>
            <div className="flex flex-wrap gap-2">
              {revising && <Button variant="outline" size="lg" disabled={pending} onClick={() => {
                setRevising(false);
                setIds(review.accepted ?? []);
                setEdited(undefined);
                onEditingChange?.(false);
              }}>Annuler la révision</Button>}
              <Button size="lg" disabled={pending || blocked}
                aria-description="Enregistre ce choix. Le brief reste à confirmer."
                onClick={() => onSave(ids,
                technical ? { text: instruction.trim(), mode: current?.mode ?? "areas" } : undefined)}>
                {action} <ArrowRight aria-hidden />
              </Button>
            </div>
          </>}
        </div>}
        {!manual && history.length > 0 && <Disclosure className="brief-decision-history" label={
          <span className="flex items-center gap-2"><History className="size-4" aria-hidden />
            {plural(history.length, "réponse pour mémoire", "réponses pour mémoire")}
          </span>
        }>
          <ul className="divide-y">
            {history.map(item => <li key={item.id} className="py-4"><DecisionReason item={item} projectId={projectId} showEffect /></li>)}
          </ul>
        </Disclosure>}
      </Disclosure>
      {remaining.length > 0 && <div className="mt-4 flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <MessagesSquare aria-hidden className="size-4" />
        {plural(remaining.length, "point ouvert", "points ouverts")} hors synthèse
        <Link prefetch={false} className="inline-flex min-w-0 items-center gap-1 font-medium text-primary hover:underline"
          href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: remaining.length === 1 ? remaining[0].id : null })}>
          <span className="truncate">{remaining.length === 1 ? remaining[0].text : "Voir dans le registre"}</span>
          <ArrowUpRight aria-hidden className="size-4 shrink-0" />
        </Link>
      </div>}
    </div>
  );
}

// These reminders are local to the affaire shell. No dependency from one business module to another.
export function DecisionGuidance({ review, section }: { review: DecisionReview; section: string }) {
  const applicable = selectEffects(review, review.accepted ?? [])?.filter(item =>
    item.target === section && (section === "submission" || section === "estimate"));
  if (!applicable?.length) return null;
  return (
    <section className="brief-section-card mb-4 text-sm">
      <strong>Décisions du brief - {section === "estimate" ? "Chiffrage" : "Remise"}</strong>
      <ul className="list-disc ps-4">{applicable.map(item => <li key={item.id}>{item.effect}</li>)}</ul>
    </section>
  );
}
