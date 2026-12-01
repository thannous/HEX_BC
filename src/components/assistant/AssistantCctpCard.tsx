"use client";

import { useEffect, useRef, useState } from "react";

import { readAssistantCctpFromPage, suggestAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import {
  CCTP_LINE_TREATMENTS, CCTP_PRESELECTION_THRESHOLD, cctpArbitrationHref, cctpRequirementHref, cctpTreatmentLabels, type CctpSuggestion,
} from "@/lib/assistant/cctp-suggestion";
import type { AssistantCctpReport } from "@/lib/assistant/workflow-contract";
import type { AssistantWorkflowOwner } from "@/lib/assistant/workflow-server";
import { cn } from "@/lib/utils";

import { AssistantCard, AssistantCardButton, AssistantCardLink } from "./AssistantCard";

type Suggestion = { state: "pending" } | { state: "done"; suggestion: CctpSuggestion } | { state: "failed"; message: string };
const percent = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 0 });
const threshold = percent.format(CCTP_PRESELECTION_THRESHOLD);

/**
 * The CCTP requirements still to arbitrate, one at a time, drawn by the application without a conversation model
 * (TI-743). It shows the prescription, a link to its cited page and, when Decisions is switched on, a suggested
 * treatment with its probability. Its actions only open the coverage review: linking, justifying, verifying,
 * preparing and confirming stay there.
 */
export function AssistantCctpCard({ owner, versionId, report, openReview }: {
  owner: AssistantWorkflowOwner;
  versionId: string;
  /** The first page of the list, as the page read it. */
  report: AssistantCctpReport;
  /** Opens the CCTP review sheet on one page of the list, at one requirement's citation. */
  openReview(report: AssistantCctpReport, requirementId: string): void;
}) {
  const [pages, setPages] = useState([report]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion>>({});
  /** One suggestion request per requirement shown, whatever the renders. */
  const requested = useRef(new Set<string>());
  const title = useRef<HTMLHeadingElement>(null);
  const items = pages.flatMap((page) => page.items);
  const more = pages.at(-1)!.nextAfterId;
  const item = items[index];
  const last = index === items.length - 1 && !more;
  const canDecide = report.canDecide;

  useEffect(() => {
    // A member who cannot arbitrate gets no suggestion: nothing is asked, nothing is spent.
    if (!item || !canDecide || requested.current.has(item.id)) return;
    requested.current.add(item.id);
    setSuggestions((current) => ({ ...current, [item.id]: { state: "pending" } }));
    void suggestAssistantCctpFromPage(owner, versionId, item.id).then(
      (result) => result.ok ? { state: "done" as const, suggestion: result.data } : { state: "failed" as const, message: result.message },
      () => ({ state: "failed" as const, message: "La suggestion est indisponible." }),
    ).then((outcome) => setSuggestions((current) => ({ ...current, [item.id]: outcome })));
  }, [item, canDecide, owner, versionId]);

  async function next() {
    if (loading || last) return;
    setError(null);
    if (index < items.length - 1) {
      setIndex(index + 1);
    } else if (more) {
      setLoading(true);
      try {
        const result = await readAssistantCctpFromPage(owner, versionId, { apres: more });
        if (!result.ok) setError(result.message);
        else if (result.data.items.length) {
          setPages((current) => [...current, result.data]);
          setIndex(index + 1);
        } else setPages((current) => [...current, result.data]);
      } catch {
        setError("Les exigences suivantes n’ont pas pu être lues.");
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
      title={<>Exigence à arbitrer <span className="tabular-nums">{count}</span></>}
      meta={item.citation ? (
        <button type="button" onClick={() => openReview(page, item.id)}
          className="cursor-pointer text-start text-(--workbook-composer-send) underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {item.citation.fileName ?? "Copie du CCTP"}, p. {item.citation.page}
        </button>
      ) : "Aucune citation consultable"}
      footer={<>
        {canDecide ? <>
          <AssistantCardLink primary href={cctpArbitrationHref(versionId, item.id, suggestion)} prefetch={false}>Arbitrer dans la revue</AssistantCardLink>
          <AssistantCardLink href={cctpRequirementHref(versionId, item.id)} prefetch={false}>Autre traitement</AssistantCardLink>
        </> : null}
        {last ? <p className="py-[5px] text-[12.5px] text-(--workbook-composer-muted) min-[520px]:ms-auto">Aucune autre exigence à arbitrer.</p>
          : <AssistantCardButton type="button" push aria-disabled={loading || undefined} aria-busy={loading || undefined}
            onClick={() => void next()}>{loading ? "Lecture…" : "Exigence suivante →"}</AssistantCardButton>}
      </>}>
      <blockquote className="mb-2 border-s-2 border-(--workbook-composer-border) ps-2.5 break-words">« {item.prescription} »</blockquote>
      {!canDecide ? null : !shown || shown.state === "pending" ? <p role="status" className="text-[11.5px] text-(--workbook-composer-muted)">Recherche d’une suggestion…</p>
        : shown.state === "failed" ? <p className="text-[11.5px] text-(--workbook-composer-muted)">Suggestion indisponible : {shown.message}</p>
          : shown.suggestion.status === "none" ? <p className="text-[11.5px] text-(--workbook-composer-muted)">{shown.suggestion.reason}</p>
            : <SuggestionMeter suggestion={shown.suggestion} />}
      {error ? <p role="alert" className="pt-1.5 text-[13px]">{error}</p> : null}
    </AssistantCard>
  );
}

function SuggestionMeter({ suggestion }: { suggestion: Extract<CctpSuggestion, { status: "suggested" }> }) {
  const lead = suggestion.preselection;
  return (
    <div role="status" aria-label="Traitement suggéré">
      {lead ? null : <p className="pb-1 text-[11.5px] text-(--workbook-composer-muted)">
        À arbitrer : aucune suggestion n’atteint {threshold}, rien n’est présélectionné.</p>}
      <dl className="grid grid-cols-[minmax(0,1fr)_60px_36px] items-center gap-x-2.5 gap-y-1 tabular-nums min-[520px]:grid-cols-[minmax(0,1fr)_120px_40px]">
        {suggestion.treatments.map(({ treatment, probability }, position) => {
          const line = position === 0 && CCTP_LINE_TREATMENTS.includes(treatment) ? suggestion.line : null;
          return (
            <div key={treatment} className="contents">
              <dt className={cn("min-w-0 break-words", position === 0 && lead && "font-[650]")}>
                {cctpTreatmentLabels[treatment]}{line ? <> · ligne « {line.title} » <span className="sr-only">({percent.format(line.probability)})</span></> : null}
              </dt>
              <dd aria-hidden="true" className="h-1.5 overflow-hidden rounded-[3px] bg-(--workbook-composer-control)">
                <i className="block h-full rounded-[3px] bg-(--workbook-composer-send)" style={{ width: `${Math.round(probability * 100)}%` }} />
              </dd>
              <dd className="text-end text-(--workbook-composer-muted)">{percent.format(probability)}</dd>
            </div>
          );
        })}
      </dl>
      {suggestion.note ? <p className="pt-1.5 text-[11.5px] text-(--workbook-composer-muted)">{suggestion.note}</p> : null}
    </div>
  );
}
