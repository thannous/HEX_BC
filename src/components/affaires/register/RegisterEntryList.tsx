"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, FileText, MessageSquare, RotateCcw, X, CircleHelp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { DefinitionList } from "@/components/ui/definition-list";
import { RegisterCardNote } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import {
  buildAffaireRegisterSectionHref, isEarlierBriefAssumption, registerKindLabel,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  isAffaireRegisterEntryResolved,
  type AffaireRegisterEntry, type RegisterAnswerSource,
} from "@/lib/affaires/register";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { ConsultationRulesCheck } from "../ConsultationRulesCheck";
import { RegisterAnswer } from "./RegisterAnswer";
import { registerSourceIds } from "@/lib/affaires/register-answer";
import { RegisterDocumentActions } from "./RegisterDocumentActions";
import type { AffaireRegisterCardProps, PendingTransition } from "./registerTypes";
import {
  formatDateTime, getEntryContextSummary, getEntryContextTags, getEntryStatusLabel,
  getEntryStatusPanel, getEntryStatusActions, getRegisterEntryImpact,
} from "./registerViewModel";

type RegisterEntryListProps = Pick<AffaireRegisterCardProps, "projectId" | "versionId" | "briefContext" | "onOpenDocuments" | "onAddDocuments"> & {
  items: AffaireRegisterEntry[];
  hasActiveFilters: boolean;
  isReadOnly: boolean;
  isMutationPending: boolean;
  focusedEntryId?: string | null;
  onOpenTransitionDialog: (transition: PendingTransition, initialComment?: string) => void;
};

function intakeHref(projectId: string, documentId: string) {
  return `/dashboard/affaires/${projectId}?view=register&intakeDocument=${documentId}#intake`;
}

type DetailProps = Omit<RegisterEntryListProps, "items" | "hasActiveFilters" | "focusedEntryId"> & {
  answer: string;
  synced?: RegisterAnswerSource;
  onAnswer: (answer: string, source?: RegisterAnswerSource) => void;
  entry: AffaireRegisterEntry;
  index: number;
  count: number;
  onMove: (index: number) => void;
};

function RegisterDetail({ entry, answer, synced, onAnswer, index, count, onMove, isReadOnly, isMutationPending, onOpenTransitionDialog, ...context }: DetailProps) {
  const { projectId, briefContext } = context;
  const impact = getRegisterEntryImpact(entry);
  const panel = getEntryStatusPanel(entry);
  const missing = entry.kind === "missing_piece";
  const decideDocument = missing && !isAffaireRegisterEntryResolved(entry.status);
  const actions = getEntryStatusActions(entry);
  const previous = isEarlierBriefAssumption(entry, briefContext?.assumptions);
  const sourceIds = registerSourceIds(entry);
  const sources = briefContext?.documents?.filter(doc => sourceIds.has(doc.documentId) && !doc.isBeingDeleted);
  const decision = entry.documentDecision;
  return <>
    <div className="flex items-center justify-between gap-2">
      <span className="reg-impact" data-blocking={impact.blocking}><StateSign kind={impact.sign} />{impact.label}</span>
      <div className="flex items-center gap-1">
        <span className="mr-1 text-xs tabular-nums text-muted-foreground">{index + 1} / {count}</span>
        <Button size="icon-sm" variant="outline" aria-label="Point précédent" disabled={!index} onClick={() => onMove(index - 1)}><ChevronLeft /></Button>
        <Button size="icon-sm" variant="outline" aria-label="Point suivant" disabled={index === count - 1} onClick={() => onMove(index + 1)}><ChevronRight /></Button>
      </div>
    </div>
    <h3 className="reg-title">{entry.text}</h3>
    <p className="text-sm text-foreground-secondary">{getEntryContextSummary(entry)}</p>
    {sources?.map(source => <a key={source.documentId} className="block text-sm text-primary underline" href={intakeHref(projectId, source.documentId)}>
      {source.fileName}</a>)}
    {entry.priorEntryId && <a className="text-sm text-primary underline"
      href={buildAffaireRegisterSectionHref({projectId, focusEntryId: entry.priorEntryId})}>
      Consulter la décision précédente
    </a>}
    {previous && <div className="reg-evidence">
      <strong>Comparer avec les hypothèses du brief actuel</strong>
      {briefContext?.assumptions?.length ? <ul className="list-disc pl-4">
        {briefContext.assumptions.map(text => <li key={text}>{text}</li>)}
      </ul> : <p>Aucune hypothèse dans le brief actuel.</p>}
      <p>Indiquez dans la décision quelle formulation fait foi.</p>
    </div>}
    {entry.resolution && <div className="reg-evidence">
      <strong>Réponse retenue</strong>
      <p>{entry.resolution}</p>
      {entry.answerSource?.kind === "client" && entry.answerSource.name !== briefContext?.clientName?.trim() &&
        <span className="text-warning">La fiche a changé depuis cette décision. Client actuel · {briefContext?.clientName || "Non renseigné"}</span>}
      {entry.answerSource?.kind === "takeoff" && briefContext?.takeoffEnabled &&
        <a target="_blank" rel="noreferrer" className="text-primary underline"
          href={affaireTakeoffZoneHref(projectId, { step: "plans" })}>
          Vérifier le métré actuel · décision prise sur la révision {entry.answerSource.revision}
        </a>}
    </div>}
    {decision && <div className="reg-evidence">
      {decision.choices.some(choice => choice.reason === "answered") && <strong>Réponse retenue</strong>}
      <span>{decision.label}</span>
      {decision.comment && <p>{decision.comment}</p>}
      {Object.entries(decision.files).map(([id,name]) =>
        briefContext?.documents?.some(doc => doc.documentId === id && !doc.isBeingDeleted) ?
          <a key={id} className="block text-primary underline" href={intakeHref(projectId, id)}>Ouvrir {name}</a>
        : <p key={id}>Pièce à vérifier dans le dossier</p>)}
    </div>}
    {decideDocument && <Disclosure className="reg-rules" label="Vérifier les pièces exigées au règlement">
      {briefContext?.documents ? <ConsultationRulesCheck projectId={projectId} documents={briefContext.documents} /> : <p>Inventaire indisponible.</p>}
    </Disclosure>}
    {(!decideDocument || entry.status !== "open" || panel.note) &&
      <div className="grid gap-1 text-sm"><strong>{panel.title}</strong>
        {(entry.status !== "open" || panel.note) && <p className="text-foreground-secondary">{panel.description}</p>}
        {panel.note && <p><strong>{panel.note.label} · </strong>{panel.note.value}</p>}
      </div>}
    {!isReadOnly && <div role="group" aria-label="Actions de statut" className="grid gap-2">
      {actions.some(action => action.key === "validate") && <RegisterAnswer
        key={"answer:" + entry.updatedAt} {...context} entry={entry} sources={sources ?? []}
        answer={answer} synced={synced} onAnswer={onAnswer} disabled={isMutationPending} />}
      {decideDocument && <RegisterDocumentActions key={"documents:" + entry.updatedAt} entry={entry} answer={answer} {...context} />}
      {actions.map(action => {
        if (answer.trim() && action.key === "validate") return null;
        if (action.key === "resume_internal" && decision?.choices.length === 2) return null;
        if (decideDocument && action.key !== "continue_with_hypothesis" && action.key !== "resume_internal") return null;
        const Icon = action.key === "validate" ? Check : action.key === "reject" ? X :
          action.key === "clarify_with_client" ? MessageSquare : RotateCcw;
        return <Button variant="ghost" key={action.key} type="button" className={decideDocument ? "reg-extra" : "reg-action"}
          data-action={action.key} disabled={isMutationPending} onClick={() => onOpenTransitionDialog(action.transition, answer)}>
          <Icon aria-hidden /><span>{action.label}{" "}<small className={decideDocument ? "sr-only" : undefined}>{action.description}</small></span><ChevronRight aria-hidden />
        </Button>;
      })}
    </div>}
    <Disclosure className="reg-trace" label="Constat initial et traçabilité">
      <DefinitionList items={[
        { term: "Sévérité", value: AFFAIRE_REGISTER_SEVERITY_LABELS[entry.severity], mono: false },
        { term: "Statut", value: getEntryStatusLabel(entry), mono: false },
        ...getEntryContextTags(entry).map(tag => ({ term: tag.label, value: <span className="inline-block max-w-[min(16rem,48cqi)] text-start wrap-anywhere">{tag.value}</span>, mono: false })),
        { term: "Mis à jour", value: formatDateTime(entry.updatedAt) },
        ...(entry.updatedByName ? [{ term: "Par", value: <span className="inline-block max-w-[min(16rem,48cqi)] wrap-anywhere">{entry.updatedByName}</span>, mono: false }] : []),
      ]} />
      {entry.history.filter(event => event.comment).map(event => <p key={event.id} className="mt-2">
        {formatDateTime(event.createdAt)} · {event.comment}
      </p>)}
    </Disclosure>
  </>;
}

export function RegisterEntryList({ items, hasActiveFilters, focusedEntryId, ...props }: Readonly<RegisterEntryListProps>) {
  const [selected, setSelected] = useState<string | null | undefined>(focusedEntryId ?? undefined);
  const [answers, setAnswers] = useState<Record<string, { text: string; synced?: RegisterAnswerSource }>>({});
  const [wide, setWide] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 760));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const impacts = new Map(items.map(item => [item, getRegisterEntryImpact(item)]));
  const rows = [...items].sort((a,b) => impacts.get(a)!.rank - impacts.get(b)!.rank);
  const chosen = selected === null ? null : rows.find(item => item.id === selected) ?? (wide ? rows[0] : null);
  function move(index: number) {
    setSelected(rows[index].id);
    const button = document.getElementById(id + "-pick-" + index);
    button?.focus({ preventScroll:true });
    if (!wide) button?.scrollIntoView?.({block:"start"});
  }

  return <div ref={ref} className="reg-workspace">
    {!rows.length ? <RegisterCardNote className="flex-wrap gap-x-2 py-2">
      <span className="text-foreground-secondary">{hasActiveFilters ? "Aucun point ne correspond à ces filtres." : "Aucun point à traiter pour le moment."}</span>
      <span>{hasActiveFilters ? "Revenez à Tous pour consulter l’ensemble du registre." : "Les hypothèses et pièces manquantes apparaîtront ici."}</span>
    </RegisterCardNote> :
    <div role="list" aria-label="Points du registre" className="reg-list" data-split={wide && Boolean(chosen)}
      style={wide && chosen ? {gridTemplateRows: "repeat(" + rows.length + ", max-content) 1fr"} : undefined}>
      {rows.map((entry,index) => {
        const impact = impacts.get(entry)!;
        const Icon = entry.kind === "assumption" ? CircleHelp : FileText;
        const answerKey = entry.id + ":" + entry.updatedAt;
        const expanded = chosen?.id === entry.id;
        const verb = props.isReadOnly ? "Consulter" : "Traiter";
        return <div key={entry.id} role="listitem" className="reg-item" data-testid="register-entry" data-blocking={impact.blocking || undefined}>
          <Button variant="ghost" type="button" id={id + "-pick-" + index} className="reg-pick" aria-expanded={expanded}
            aria-label={verb + " " + entry.text} aria-current={focusedEntryId === entry.id || undefined}
            aria-describedby={id + "-summary-" + index} aria-controls={expanded ? id + "-detail" : undefined}
            onClick={event => {
              if (window.getSelection()?.isCollapsed === false) return;
              event.currentTarget.focus({preventScroll:true});
              setSelected(expanded && !wide ? null : entry.id);
            }}>
            <Icon data-kind={entry.kind} aria-hidden />
            <span className="min-w-0">
              <strong className="affaire-register-sentence" title={entry.text}>{entry.text}</strong>
              <span className="reg-sub" id={id + "-summary-" + index}>
                <span>{registerKindLabel(entry)}</span>
                <span>{impact.label}</span>
                {isEarlierBriefAssumption(entry,props.briefContext?.assumptions) && <span className="text-warning">Absente du brief actuel · à rapprocher</span>}
              </span>
              {entry.documentDecision && <span className="reg-decision">{entry.documentDecision.label}</span>}
            </span>
            <ChevronRight aria-hidden />
          </Button>
          {expanded && <div className="reg-detail" id={id + "-detail"}>
            <RegisterDetail {...props} answer={answers[answerKey]?.text ?? ""} synced={answers[answerKey]?.synced}
              onAnswer={(text, synced) => setAnswers(current => ({ ...current, [answerKey]: { text, synced } }))} entry={entry} index={index} count={rows.length} onMove={move} />
          </div>}
        </div>;
      })}
    </div>}
  </div>;
}
