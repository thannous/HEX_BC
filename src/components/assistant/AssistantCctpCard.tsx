"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { readAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { DefinitionList } from "@/components/ui/definition-list";
import {
  CCTP_LINE_TREATMENTS, CCTP_PRESELECTION_THRESHOLD, cctpArbitrationHref, cctpRequirementHref, cctpTreatmentLabels, type CctpSuggestion,
} from "@/lib/assistant/cctp-suggestion";
import type { AssistantCctpReport } from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";
import { cn } from "@/lib/utils";

import {
  AssistantCard, AssistantCardButton, AssistantCardEnd, AssistantCardLink, AssistantCardNote, AssistantCardSource,
} from "./AssistantCard";
import { cctpSuggestionRetryable, type CctpCardMemory } from "./cctp-card-memory";

const percent = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 0 });
const threshold = percent.format(CCTP_PRESELECTION_THRESHOLD);

/**
 * The CCTP requirements still to arbitrate, one at a time, drawn by the application without a conversation model
 * (TI-743). It shows the prescription, a link to its cited page and, when Decisions is switched on, a suggested
 * treatment with its probability. Its actions only open the coverage review: linking, justifying, verifying,
 * preparing and confirming stay there. Its place in the list and its suggestions live in the chatbox's `memory`:
 * drawn again, the card asks nothing twice.
 */
export function AssistantCctpCard({ owner, versionId, memory, openReview }: {
  owner: AssistantWorkflowOwner;
  versionId: string;
  memory: CctpCardMemory;
  /** Opens the CCTP review sheet on one page of the list, at one requirement's citation. */
  openReview(report: AssistantCctpReport, requirementId: string): void;
}) {
  const { pages, index, suggestions } = useSyncExternalStore(memory.subscribe, memory.getSnapshot, memory.getSnapshot);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const items = pages.flatMap((page) => page.items);
  const more = pages.at(-1)!.nextAfterId;
  const item = items[index];
  const itemId = item?.id;
  const last = index === items.length - 1 && !more;
  const canDecide = pages[0].canDecide;

  useEffect(() => {
    // A member who cannot arbitrate gets no suggestion: nothing is asked, nothing is spent.
    if (itemId && canDecide) memory.suggest(itemId);
  }, [memory, itemId, canDecide]);

  async function next() {
    if (loading || last) return;
    setError(null);
    if (index < items.length - 1) {
      memory.show(index + 1);
    } else if (more) {
      setLoading(true);
      try {
        const result = await readAssistantCctpFromPage(owner, versionId, { apres: more });
        if (!result.ok) setError(result.message);
        else {
          memory.addPage(result.data);
          if (result.data.items.length) memory.show(index + 1);
        }
      } catch {
        setError("Les exigences suivantes n'ont pas pu être lues.");
      } finally {
        setLoading(false);
      }
    }
  }
  // The last requirement has no « Exigence suivante »: the focus it held goes to the card's title.
  const lastShown = useRef(last);
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (last && !lastShown.current && lost) title.current?.focus({ preventScroll: true });
    lastShown.current = last;
  }, [last]);

  if (!item) return null;
  const page = pages.find((entry) => entry.items.some(({ id }) => id === item.id))!;
  const shown = suggestions[item.id];
  const suggestion = shown?.state === "done" ? shown.suggestion : null;
  const count = `${index + 1} / ${items.length}${more ? "+" : ""}`;
  return (
    <AssistantCard label={`Exigence à arbitrer ${count}`} titleRef={title}
      title={<>Exigence à arbitrer <span className="typo-data font-normal">{count}</span></>}
      footer={<>
        {canDecide ? <>
          {/* The arbitration is the card's decision: it opens the review on this requirement, where it is confirmed. */}
          <AssistantCardLink tone="ink" href={cctpArbitrationHref(versionId, item.id, suggestion)} prefetch={false}>Arbitrer dans la revue</AssistantCardLink>
          <AssistantCardLink tone="outline" href={cctpRequirementHref(versionId, item.id)} prefetch={false}>Autre traitement</AssistantCardLink>
        </> : null}
        {last ? <AssistantCardEnd>Aucune autre exigence à arbitrer.</AssistantCardEnd>
          : <AssistantCardButton tone="quiet" type="button" push aria-disabled={loading || undefined} aria-busy={loading || undefined}
            onClick={() => void next()}>{loading ? "Lecture…" : "Exigence suivante →"}</AssistantCardButton>}
      </>}>
      <blockquote className="m-0 border-s-2 border-(--workbook-composer-border) ps-2 break-words">« {item.prescription} »</blockquote>
      {!canDecide ? null : !shown || shown.state === "pending" ? <AssistantCardNote role="status">Recherche d&apos;une suggestion…</AssistantCardNote>
        : shown.state === "failed" ? <AssistantCardNote>Suggestion indisponible : {shown.message}</AssistantCardNote>
          : shown.suggestion.status === "none" ? <AssistantCardNote>{shown.suggestion.reason}</AssistantCardNote>
            : <SuggestionMeter suggestion={shown.suggestion} />}
      {canDecide && cctpSuggestionRetryable(shown) ? (
        <AssistantCardButton tone="quiet" type="button" className="self-start" onClick={() => memory.suggest(item.id, true)}>Redemander la suggestion</AssistantCardButton>
      ) : null}
      {/* Last, as on the board: the requirement's cited page, which opens the review's copy at that page. */}
      <DefinitionList items={[{ term: "Source", mono: false, value: item.citation ? (
        <AssistantCardSource reference onClick={() => openReview(page, item.id)}>
          {`${item.citation.fileName ?? "Copie du CCTP"}, p. ${item.citation.page}`}
        </AssistantCardSource>
      ) : <span className="text-(--workbook-composer-muted)">Aucune citation consultable</span> }]} />
      {error ? <AssistantCardNote tone="plain" role="alert">{error}</AssistantCardNote> : null}
    </AssistantCard>
  );
}

function SuggestionMeter({ suggestion }: { suggestion: Extract<CctpSuggestion, { status: "suggested" }> }) {
  const lead = suggestion.preselection;
  return (
    <div role="status" aria-label="Traitement suggéré">
      {lead ? null : <AssistantCardNote className="pb-1">
        À arbitrer : aucune suggestion n&apos;atteint {threshold}, rien n&apos;est présélectionné.</AssistantCardNote>}
      <dl className="m-0 grid grid-cols-[minmax(0,1fr)_60px_36px] items-center gap-x-2 gap-y-1 @min-[28rem]:grid-cols-[minmax(0,1fr)_120px_40px]">
        {suggestion.treatments.map(({ treatment, probability }, position) => {
          const line = position === 0 && CCTP_LINE_TREATMENTS.includes(treatment) ? suggestion.line : null;
          return (
            <div key={treatment} className="contents">
              <dt className={cn("min-w-0 break-words", position === 0 && lead && "font-semibold")}>
                {cctpTreatmentLabels[treatment]}{line ? <> - ligne « {line.title} » <span className="sr-only">({percent.format(line.probability)})</span></> : null}
              </dt>
              <dd aria-hidden="true" className="h-1.5 overflow-hidden rounded-tag bg-(--workbook-composer-control)">
                <i className="block h-full rounded-tag bg-(--workbook-composer-accent)" style={{ width: `${Math.round(probability * 100)}%` }} />
              </dd>
              <dd className="typo-data m-0 text-end text-(--workbook-composer-muted)">{percent.format(probability)}</dd>
            </div>
          );
        })}
      </dl>
      {suggestion.note ? <AssistantCardNote className="pt-2">{suggestion.note}</AssistantCardNote> : null}
    </div>
  );
}
