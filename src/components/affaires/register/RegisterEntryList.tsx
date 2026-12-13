"use client";

import { type MouseEvent, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { RegisterCardNote } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import {
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_SEVERITY_LABELS,
  type AffaireRegisterEntry,
} from "@/lib/affaires/register";
import { cn } from "@/lib/utils";

import type { AffaireRegisterCardProps, PendingTransition } from "./registerTypes";
import { ConsultationRulesCheck } from "../ConsultationRulesCheck";
import {
  formatDateTime,
  getEntryContextSummary,
  getEntryContextTags,
  getEntryStatusLabel,
  getEntryStatusPanel,
  getEntryStatusActions,
  getRegisterEntryImpact,
} from "./registerViewModel";

type RegisterEntryListProps = {
  projectId?: string;
  briefContext?: AffaireRegisterCardProps["briefContext"];
  items: AffaireRegisterEntry[];
  hasActiveFilters: boolean;
  isReadOnly: boolean;
  isMutationPending: boolean;
  pendingEntryId: string | null;
  focusedEntryId?: string | null;
  onOpenTransitionDialog: (transition: PendingTransition) => void;
};

/** The columns a point's detail spans. */
const COLUMN_COUNT = 4;

function ImpactLabel({ impact }: Readonly<{ impact: ReturnType<typeof getRegisterEntryImpact> }>) {
  return (
    <span className={cn("inline-flex items-center gap-1 align-top", impact.blocking ? "font-medium text-foreground" : "text-foreground-secondary")}>
      <StateSign kind={impact.sign} />
      {impact.label}
    </span>
  );
}

/**
 * A free value of the point's detail (a file name, a scope, a person): bounded and wrapped anywhere, so a long one never
 * pushes its term onto two lines.
 */
function BoundedValue({ children }: Readonly<{ children: string }>) {
  // Bounded by the table's frame (a container), so a phone keeps room for the term too.
  return <span className="inline-block max-w-[min(16rem,50cqi)] text-start [overflow-wrap:anywhere]">{children}</span>;
}

/**
 * Whether a press on a point's row is meant to open it: not a press its own control already handles, nor the end of a
 * text selection in the row.
 */
function opensFromRow(event: MouseEvent<HTMLTableRowElement>) {
  if (event.target instanceof Element && event.target.closest("a, button, input, select, textarea, label")) return false;
  return window.getSelection()?.isCollapsed !== false;
}

/**
 * One point: its row (the sentence first, its type, its impact, the action that opens it), then its detail under it.
 * Both rows form one group, so the point is read and found as a whole. A press anywhere on the row opens the point, with
 * a pen as with a mouse; the keyboard and assistive technologies keep its one named control.
 */
function RegisterEntryRows({
  projectId,
  briefContext,
  entry,
  isReadOnly,
  isMutationPending,
  pendingEntryId,
  expanded,
  focused,
  onToggle,
  onOpenTransitionDialog,
}: Readonly<Omit<RegisterEntryListProps, "items" | "hasActiveFilters" | "focusedEntryId"> & {
  entry: AffaireRegisterEntry;
  expanded: boolean;
  focused: boolean;
  onToggle: () => void;
}>) {
  const detailsId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const isPendingEntry = isMutationPending && pendingEntryId === entry.id;
  const impact = getRegisterEntryImpact(entry);
  const statusPanel = getEntryStatusPanel(entry);
  const kind = AFFAIRE_REGISTER_KIND_LABELS[entry.kind];
  const previous = entry.kind === "assumption" && entry.originKind === "ai" && !entry.versionId &&
    briefContext?.assumptions && !briefContext.assumptions.includes(entry.text);
  const verb = isReadOnly ? "Consulter" : "Traiter";

  return (
    <tbody data-testid="register-entry" data-blocking={impact.blocking || undefined}>
      <tr
        aria-current={focused ? "true" : undefined}
        className="affaire-register-row"
        onClick={(event) => {
          if (!opensFromRow(event)) return;
          // As if the control had been pressed: the keyboard goes on from the point opened.
          toggleRef.current?.focus({ preventScroll: true });
          onToggle();
        }}
      >
        <th scope="row" className="affaire-register-point">
          {/* Two lines at most while closed: the columns said elsewhere fold first, and the whole sentence is in the
              title and in the opened point. */}
          <span className="affaire-register-sentence" title={expanded ? undefined : entry.text}>{entry.text}</span>
          {previous && <span className="block text-xs font-medium text-warning">Absente du brief actuel · à rapprocher</span>}
          <div data-unfold-below="48" className="text-xs text-muted-foreground">
            <span data-unfold-below="36"><ImpactLabel impact={impact} /> · </span>
            {kind}
          </div>
        </th>
        <td data-fold-below="48" id={detailsId + "-kind"} className="text-muted-foreground">{kind}</td>
        <td data-fold-below="36" id={detailsId + "-impact"}><ImpactLabel impact={impact} /></td>
        <td className="text-end">
          <Button
            ref={toggleRef}
            variant="ghost"
            size="sm"
            className="gap-1 px-2 pointer-coarse:h-11 pointer-coarse:min-w-11"
            aria-label={verb + " " + entry.text}
            aria-describedby={detailsId + "-kind " + detailsId + "-impact"}
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={onToggle}
          >
            <span data-fold-below="36">{verb}</span>
            <ChevronRight aria-hidden="true" className={cn("transition-transform duration-150 motion-reduce:transition-none", expanded && "rotate-90")} />
          </Button>
        </td>
      </tr>
      <tr id={detailsId} hidden={!expanded} className="affaire-register-detail">
        <td colSpan={COLUMN_COUNT}>
          <div className="grid gap-6 @min-[40rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-4">
              <p className="text-sm text-foreground-secondary">{getEntryContextSummary(entry)}</p>
              {expanded && projectId && entry.kind === "missing_piece" &&
                <ConsultationRulesCheck projectId={projectId} documents={briefContext?.documents} />}
              {previous && <div className="space-y-2 text-sm">
                <strong>Comparer avec les hypothèses du brief actuel</strong>
                {briefContext?.assumptions?.length ? <ul className="list-disc pl-4">
                  {briefContext.assumptions.map(text => <li key={text}>{text}</li>)}
                </ul> : <p>Aucune hypothèse dans le brief actuel.</p>}
                <p>Si cette formulation a été remplacée, précisez laquelle fait foi dans la décision. Gardez les obligations distinctes ouvertes.</p>
              </div>}
              <DefinitionList items={[
                { term: "Sévérité", value: AFFAIRE_REGISTER_SEVERITY_LABELS[entry.severity], mono: false },
                { term: "Statut", value: getEntryStatusLabel(entry), mono: false },
                ...getEntryContextTags(entry).map((tag) => ({ term: tag.label, value: <BoundedValue>{tag.value}</BoundedValue>, mono: false })),
                { term: "Mis à jour", value: formatDateTime(entry.updatedAt) },
                ...(entry.updatedByName ? [{ term: "Par", value: <BoundedValue>{entry.updatedByName}</BoundedValue>, mono: false }] : []),
              ]} />
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <h3 className="text-xs font-semibold text-foreground">{statusPanel.title}</h3>
              <p className="text-sm text-muted-foreground">{statusPanel.description}</p>
              {statusPanel.note ? (
                <p className="text-sm text-foreground-secondary">
                  <strong className="block font-medium text-foreground">{statusPanel.note.label}</strong>
                  {statusPanel.note.value}
                </p>
              ) : null}
              {!isReadOnly ? (
                <div className="mt-2 flex max-w-md flex-col gap-2" role="group" aria-label="Actions de statut">
                  {getEntryStatusActions(entry).map((action) => (
                    <Button
                      key={action.key}
                      variant="outline"
                      size="lg"
                      className="h-auto min-h-10 w-full flex-col items-start gap-0 px-4 py-2 text-start whitespace-normal"
                      disabled={isPendingEntry}
                      onClick={() => onOpenTransitionDialog(action.transition)}
                    >
                      {/* The space keeps the two parts apart in the button's name; a flex container does not draw it. */}
                      <span className="text-sm font-semibold text-foreground">{action.label}</span>{" "}
                      <span className="text-xs font-normal text-muted-foreground">{action.description}</span>
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </td>
      </tr>
    </tbody>
  );
}

export function RegisterEntryList({
  items,
  hasActiveFilters,
  focusedEntryId,
  ...props
}: Readonly<RegisterEntryListProps>) {
  const [expandedId, setExpandedId] = useState<string | null>(focusedEntryId ?? null);
  const sortedItems = [...items].sort((left, right) => getRegisterEntryImpact(left).rank - getRegisterEntryImpact(right).rank);

  if (items.length === 0) {
    return (
      <RegisterCardNote className="flex-wrap gap-x-2 py-2">
        <span className="text-foreground-secondary">
          {hasActiveFilters ? "Aucun point ne correspond à ces filtres." : "Aucun point à traiter pour le moment."}
        </span>
        <span>{hasActiveFilters ? "Revenez à Tous pour consulter l’ensemble du registre." : "Les hypothèses et pièces manquantes apparaîtront ici."}</span>
      </RegisterCardNote>
    );
  }

  return (
    <div className="register-table-frame">
      <table className="register-table affaire-register-table" data-register="synthese" aria-label="Points du registre">
        <thead>
          <tr>
            <th scope="col">Point</th>
            <th scope="col" data-fold-below="48">Type</th>
            <th scope="col" data-fold-below="36">Impact</th>
            <th scope="col"><span className="sr-only">Action</span></th>
          </tr>
        </thead>
        {sortedItems.map((entry) => (
          <RegisterEntryRows
            key={entry.id}
            entry={entry}
            expanded={expandedId === entry.id}
            focused={focusedEntryId === entry.id}
            onToggle={() => setExpandedId(expandedId === entry.id ? null : entry.id)}
            {...props}
          />
        ))}
      </table>
    </div>
  );
}
