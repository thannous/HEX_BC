"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, FileText, MessageSquare, RotateCcw, X, CircleHelp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { DefinitionList } from "@/components/ui/definition-list";
import { RegisterCardNote } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import {
  buildAffaireRegisterHubHref, registerKindLabel,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  isAffaireRegisterEntryResolved,
  type AffaireRegisterEntry,
} from "@/lib/affaires/register";
import { ConsultationRulesCheck } from "../ConsultationRulesCheck";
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
  onOpenTransitionDialog: (transition: PendingTransition) => void;
};

function isPrevious(entry: AffaireRegisterEntry, brief?: AffaireRegisterCardProps["briefContext"]) {
  return !entry.code && entry.kind === "assumption" && entry.originKind === "ai" && !entry.versionId &&
    brief?.assumptions && !brief.assumptions.includes(entry.text);
}

type DetailProps = Omit<RegisterEntryListProps, "items" | "hasActiveFilters" | "focusedEntryId"> & {
  entry: AffaireRegisterEntry;
  index: number;
  count: number;
  onMove: (index: number) => void;
};

function RegisterDetail({ entry, index, count, onMove, isReadOnly, isMutationPending, onOpenTransitionDialog, ...context }: DetailProps) {
  const { projectId, briefContext } = context;
  const impact = getRegisterEntryImpact(entry);
  const panel = getEntryStatusPanel(entry);
  const missing = entry.kind === "missing_piece";
  const decideDocument = missing && !isAffaireRegisterEntryResolved(entry.status);
  const actions = getEntryStatusActions(entry);
  const previous = isPrevious(entry, briefContext);
  const sourceIds = new Set([entry.sourceDocumentId, ...(entry.briefSourceIds ?? [])]);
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
    {sources?.map(source => <a key={source.documentId} className="block text-sm text-primary underline" href={`/dashboard/affaires/${projectId}?view=register&intakeDocument=${source.documentId}#intake`}>
      {source.fileName}</a>)}
    {entry.priorEntryId && <a className="text-sm text-primary underline"
      href={buildAffaireRegisterHubHref({projectId, focusEntryId: entry.priorEntryId}) + "#register"}>
      Consulter la décision précédente
    </a>}
    {previous && <div className="reg-evidence">
      <strong>Comparer avec les hypothèses du brief actuel</strong>
      {briefContext?.assumptions?.length ? <ul className="list-disc pl-4">
        {briefContext.assumptions.map(text => <li key={text}>{text}</li>)}
      </ul> : <p>Aucune hypothèse dans le brief actuel.</p>}
      <p>Indiquez dans la décision quelle formulation fait foi.</p>
    </div>}
    {decision && <div className="reg-evidence">
      <strong>{decision.label}</strong>
      {decision.comment && <p>{decision.comment}</p>}
      {Object.entries(decision.files).map(([id,name]) =>
        briefContext?.documents?.some(doc => doc.documentId === id && !doc.isBeingDeleted) ?
          <a key={id} className="block text-primary underline" href={`/dashboard/affaires/${projectId}?view=register&intakeDocument=${id}#intake`}>Ouvrir {name}</a>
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
      {decideDocument && <>
        <strong className="text-sm">Quelle est la situation du document ?</strong>
        <RegisterDocumentActions key={entry.updatedAt} entry={entry} {...context} />
      </>}
      {actions.map(action => {
        if (action.key === "resume_internal" && decision?.choices.length === 2) return null;
        if (decideDocument && action.key !== "continue_with_hypothesis" && action.key !== "resume_internal" &&
          !(entry.originKind === "manual" && action.key === "validate")) return null;
        const Icon = action.key === "validate" ? Check : action.key === "reject" ? X :
          action.key === "clarify_with_client" ? MessageSquare : RotateCcw;
        return <Button variant="ghost" key={action.key} type="button" className={decideDocument ? "reg-extra" : "reg-action"}
          data-action={action.key} disabled={isMutationPending} onClick={() => onOpenTransitionDialog(action.transition)}>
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
  const [wide, setWide] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 760));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const rows = [...items].sort((a,b) => getRegisterEntryImpact(a).rank - getRegisterEntryImpact(b).rank);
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
        const impact = getRegisterEntryImpact(entry);
        const Icon = entry.kind === "assumption" ? CircleHelp : FileText;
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
                {isPrevious(entry,props.briefContext) && <span className="text-warning">Absente du brief actuel · à rapprocher</span>}
              </span>
              {entry.documentDecision && <span className="reg-decision">{entry.documentDecision.label}</span>}
            </span>
            <ChevronRight aria-hidden />
          </Button>
          {expanded && <div className="reg-detail" id={id + "-detail"}>
            <RegisterDetail {...props} entry={entry} index={index} count={rows.length} onMove={move} />
          </div>}
        </div>;
      })}
    </div>}
  </div>;
}
