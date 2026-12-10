"use client";

import { Info, X } from "lucide-react";
import type { ReactNode } from "react";

import type { AnalysisReviewEvidence } from "@/lib/takeoff/analysis-review";
import type { ItemDetailDocumentState } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { ItemDetailLocateMarks } from "@/components/takeoff/item-detail/ItemDetailLocateMarks";
import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWorkspaceNarrow } from "@/components/workspace";
import type { ItemDetailPlanView } from "@/lib/takeoff/item-detail-contracts";
import { locatableObservations } from "@/lib/takeoff/count-mark-locate-contracts";
import { UNAVAILABLE_ITEM_REASON, type describeItemUncertainty } from "@/lib/takeoff/item-uncertainty";
import type { ItemDetailLine, ItemDetailObservation, ItemDetailPlanChoice } from "@/lib/takeoff/item-detail";
import { formatItemDetailDate, formatItemDetailPages, itemDetailOutcomeLabel } from "@/lib/takeoff/item-detail-labels";
import {
  ITEM_ANOMALY_LABELS, ITEM_DECISION_LABELS, ITEM_SET_ASIDE_REASON_LABELS, ITEM_UNIT_STATE_LABELS, describeItemLineState, formatItemQuantity,
  itemGapToVerify,
  itemLineReasonLabel,
} from "@/lib/takeoff/item-table-labels";
import { CONFIDENCE_LEVEL_LABELS, quantityConfidence } from "@/lib/takeoff/quantity-review-policy";

/**
 * « Détails du poste » (ⓘ): what the « Poste sélectionné » window no longer lays in its body, one press away in a bubble
 * over the plan (to the window's left from 64rem, under its heading under it). Three tabs:
 * - « Résumé »: the whole lot path, the terms (measured, planned in the DPGF, the gap, retained, the plan shown's own
 *   figure, the plan and its page), the state, the source and what the reading said, whole;
 * - « Preuve »: the proof, or why the reading found nothing (pages searched, decisions, observations, « Situer sur le
 *   plan »), as the window's fold said it;
 * - « Historique »: the poste's journal, read only while its tab is shown.
 * Échap closes the bubble alone and gives the focus back to ⓘ; the window and the screen stay.
 */

export type PosteInfoTab = "resume" | "preuve" | "historique";
export type PosteInfoState = { open: boolean; tab: PosteInfoTab };

export const who = (names: Record<string, string>, actorId: string) => names[actorId] ?? "un membre";

const TAB_LABELS: Record<PosteInfoTab, string> = { resume: "Résumé", preuve: "Preuve", historique: "Historique" };

/** ⓘ and its bubble. Opened from ⓘ, it shows « Résumé »; « Pourquoi ? » in the window opens it on « Preuve ». */
export function PosteInfo({ state, onChange, summary, proof, history }: {
  state: PosteInfoState; onChange: (state: PosteInfoState) => void; summary: ReactNode; proof: ReactNode; history: ReactNode;
}) {
  const narrow = useWorkspaceNarrow();
  const panels: Record<PosteInfoTab, ReactNode> = { resume: summary, preuve: proof, historique: history };
  return (
    <Popover open={state.open} onOpenChange={(open) => onChange(open ? { open, tab: "resume" } : { ...state, open: false })}>
      {/* Its tooltip names it (`type="label"`): the name is not said twice. */}
      <Tooltip type="label">
        <TooltipTrigger render={<PopoverTrigger render={<Button type="button" size="icon-xs" variant="ghost"
          className="pointer-coarse:size-11 aria-expanded:bg-secondary aria-expanded:text-foreground" data-testid="poste-details" />} />}>
          <Info aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>Détails du poste</TooltipContent>
      </Tooltip>
      <PopoverContent side={narrow ? "bottom" : "left"} align={narrow ? "end" : "start"} sideOffset={8} collisionPadding={16}
        data-testid="poste-detail-bulle"
        className="max-h-[min(36rem,calc(100dvh-2rem))] w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto overscroll-contain p-0 motion-reduce:animate-none">
        <div className="flex items-center gap-2 py-1 pe-1 ps-4">
          <PopoverTitle className="min-w-0 flex-1 text-sm font-semibold">Détails du poste</PopoverTitle>
          <Button type="button" size="icon-xs" variant="ghost" className="pointer-coarse:size-11" aria-label="Fermer : Détails du poste"
            onClick={() => onChange({ ...state, open: false })}>
            <X aria-hidden="true" />
          </Button>
        </div>
        <Tabs value={state.tab} onValueChange={(tab) => { if (tab) onChange({ ...state, tab: tab as PosteInfoTab }); }} className="gap-0">
          <TabsList aria-label="Détails du poste" variant="line" className="h-auto! w-full justify-start border-b border-border-subtle px-4">
            {(Object.keys(TAB_LABELS) as PosteInfoTab[]).map((tab) => (
              <TabsTrigger key={tab} value={tab} className="flex-none">{TAB_LABELS[tab]}</TabsTrigger>
            ))}
          </TabsList>
          {(Object.keys(TAB_LABELS) as PosteInfoTab[]).map((tab) => (
            <TabsContent key={tab} value={tab} className="space-y-4 p-4" data-testid={tab === "preuve" ? "poste-detail-preuve" : undefined}>
              {panels[tab]}
            </TabsContent>
          ))}
        </Tabs>
      </PopoverContent>
    </Popover>
  );
}

const READING_STATUS: Record<string, string> = {
  pending: "lecture en attente", processing: "lecture en cours", completed: "lecture terminée", applied: "lecture terminée",
  failed: "lecture en échec", canceled: "lecture arrêtée",
};
const readCompleted = (status: string) => status === "completed" || status === "applied";

/**
 * What is known of the bytes shown: « verified » only once the attested route served them (it checks their digest), and
 * « read by this analysis » only for a reading that ran; the rest is said as it is.
 */
function sourceText(plan: ItemDetailPlanView, state: ItemDetailDocumentState) {
  const reading = plan.reading;
  const status = reading ? READING_STATUS[reading.status] ?? "lecture dans un état inconnu" : null;
  const pages = plan.plan.pagesRead.length ? ` Pages demandées : ${formatItemDetailPages(plan.plan.pagesRead)}.` : "";
  const finished = reading?.finishedAt && readCompleted(reading.status) ? ` Lecture terminée le ${formatItemDetailDate(reading.finishedAt)}.` : "";
  switch (plan.document.kind) {
    case "attested": {
      const what = reading && readCompleted(reading.status) ? "Octets lus par cette analyse" : `Copie scellée pour cette analyse (${status})`;
      const served = state === "served" ? `${what}, servis et vérifiés (empreinte conforme).`
        : state === "failed" ? "La copie scellée n’a pas pu être servie." : `${what} : ouverture en cours.`;
      return `${served}${finished}${pages}`;
    }
    case "dossier":
      return state === "failed" ? "La copie actuelle du dossier n’a pas pu être ouverte."
        : "Copie actuelle du dossier au moment de l’ouverture, signée pour vous.";
    default:
      return `Plan non affichable.${reading ? ` Analyse : ${status}.` : ""}`;
  }
}

const heading = "pt-1 typo-meta";

/** « Résumé »: the path, the terms, the state, the source and the reading's words, whole. */
export function PosteSummary({ path, terms, line, showPosteDecision, proofPage, selectedObservation, plan, documentState, lecture,
  proofTitle, onProof, onObservation, onPage }: {
  path: string | null; terms: DefinitionItem[]; line: ItemDetailLine; showPosteDecision: boolean;
  proofPage: { page: number; observation: ItemDetailObservation | null } | null; selectedObservation: string | null;
  plan: ItemDetailPlanView | null; documentState: ItemDetailDocumentState; lecture: string | null; proofTitle: string;
  onProof: () => void; onObservation: (observation: ItemDetailObservation) => void; onPage: (page: number) => void;
}) {
  // A gap the member decided on is said in the terms above, no longer among what is to verify (N60).
  const reasons = itemGapToVerify(line) ? line.reasons : line.reasons.filter((reason) => reason !== "dpgf_gap");
  const proofObservation = proofPage?.observation ?? null;
  return (
    <>
      {path ? <p className="text-xs text-foreground-secondary">{path}</p> : null}
      <DefinitionList className="border-y border-border-subtle py-2" items={terms} />
      <section className="space-y-1" aria-label="État">
        <h3 className={heading}>État</h3>
        <p>{describeItemLineState(line)}{showPosteDecision && line.decision !== "none" ? ` · ${ITEM_DECISION_LABELS[line.decision]}` : ""}</p>
        <p>{line.coverage.expected === 0 ? "Aucun plan lu" : `${line.coverage.answered} plan${line.coverage.answered > 1 ? "s" : ""} sur ${line.coverage.expected} ont répondu`}
          {line.coverage.inFlight ? ` · ${line.coverage.inFlight} en lecture` : ""}</p>
        {proofObservation ? (
          <Button variant="link" size="xs" className="h-auto p-0" aria-pressed={proofObservation.observationId === selectedObservation}
            onClick={() => onObservation(proofObservation)}>Voir page {proofObservation.page}</Button>
        ) : proofPage ? (
          <Button variant="link" size="xs" className="h-auto p-0" onClick={() => onPage(proofPage.page)}>Voir page {proofPage.page}</Button>
        ) : null}
        {reasons.length ? <p className="text-xs">{[...new Set(reasons.map((reason) => itemLineReasonLabel(reason, line)))].join(" · ")}</p> : null}
        <p className="text-xs text-muted-foreground">
          Couverture : {line.coverage.answered}/{line.coverage.expected} plan{line.coverage.expected > 1 ? "s" : ""}
        </p>
      </section>
      <section className="space-y-1" aria-label="Source">
        <h3 className={heading}>Source</h3>
        {plan ? (
          <>
            <p>{plan.plan.name}{plan.plan.generation ? ` · génération ${plan.plan.generation}` : ""}</p>
            <p className="text-xs text-muted-foreground">{sourceText(plan, documentState)}</p>
          </>
        ) : <p className="text-muted-foreground">—</p>}
      </section>
      {lecture ? (
        <section className="space-y-1" aria-label="Lecture">
          <h3 className={heading}>Lecture</h3>
          <p>{lecture}</p>
        </section>
      ) : null}
      <Button variant="link" size="xs" className="h-auto p-0 text-start whitespace-normal" onClick={onProof}>{proofTitle}</Button>
    </>
  );
}

type Answer = NonNullable<Extract<ItemDetailPlanChoice, { kind: "reading" }>["reading"]["answer"]>;
type Reading = Extract<ItemDetailPlanChoice, { kind: "reading" }>["reading"];

/**
 * « Preuve »: the proof of the reading shown, or why it found nothing, as the window's fold said it. An earlier reading
 * shows its own record, never the current reading's decisions.
 */
export function PosteProof({ projectId, title, line, choice, earlier, historical, proof, unavailable, answer, reading, hand, uncertainty,
  enter, showPosteDecision, deadEnd, deadEndSentence, names, handAnalysis, neverReadMessage, selectedObservation, onObservation, onPage }: {
  projectId: string; title: string; line: ItemDetailLine; choice: ItemDetailPlanChoice; earlier: boolean;
  historical: AnalysisReviewEvidence | null; proof: "pending" | "proven" | "unproven" | null; unavailable: boolean;
  answer: Answer | null; reading: Reading | null; hand: boolean; uncertainty: ReturnType<typeof describeItemUncertainty> | null;
  /** « Saisir » where the uncertainty asks for an entry and one is offered. */
  enter: (() => void) | null; showPosteDecision: boolean; deadEnd: boolean; deadEndSentence: string; names: Record<string, string>;
  handAnalysis: ReactNode; neverReadMessage: string; selectedObservation: string | null;
  onObservation: (observation: ItemDetailObservation) => void; onPage: (page: number) => void;
}) {
  return (
    <>
      <h3 className={heading}>{title}</h3>
      {earlier && historical ? (
        <div className="space-y-2">
          {historical.reason ? <p>{historical.reason}</p> : null}
          {historical.observations.slice(0, 3).map((observation) => (
            <div key={observation.id}>
              <Button variant="link" size="xs" className="h-auto p-0" onClick={() => onPage(observation.page)}>Page {observation.page}</Button>
              <p className="text-xs">{observation.evidence}</p>
            </div>
          ))}
          {historical.pages.length ? <p className="text-xs text-muted-foreground">Pages cherchées : {formatItemDetailPages(historical.pages)}</p> : null}
        </div>
      ) : earlier && proof === "pending" ? (
        <p className="text-muted-foreground" role="status">Vérification de cette lecture pour ce poste…</p>
      ) : earlier && proof !== "proven" ? (
        <p className="text-muted-foreground">Cette lecture n’a pas pu être vérifiée pour ce poste.</p>
      ) : earlier ? (
        <p>Lecture antérieure du poste sur ce plan : sa preuve n’est pas celle de la lecture actuelle, qui est montrée
          depuis les autres plans du poste.</p>
      ) : choice.kind === "dossier" || choice.kind === "source" ? (
        <>
          <p>À mesurer : aucune analyse n’a encore lu ce poste sur ce plan. Le plan affiché est celui du dossier.</p>
          {choice.kind === "dossier" ? handAnalysis : null}
        </>
      ) : choice.kind === "none" ? (
        <p>{neverReadMessage}</p>
      ) : choice.kind === "mismatch" ? (
        <p>Aucun plan n’est associé à ce poste pour le moment.</p>
      ) : unavailable ? (
        <p>{UNAVAILABLE_ITEM_REASON}</p>
      ) : !answer ? (
        <p>{reading ? ITEM_UNIT_STATE_LABELS[reading.unit] : "Pas de lecture"} : aucune réponse de ce plan pour ce poste.</p>
      ) : answer.outcome === "not_found" ? (
        <p data-testid="poste-detail-not-found">
          Non trouvé sur les pages cherchées : {formatItemDetailPages(answer.searchedPages)}. Aucun repère n’est proposé.
        </p>
      ) : (
        <>
          {uncertainty ? (
            <div className="space-y-1">
              {uncertainty.candidate ? <p className="font-medium">{uncertainty.candidate}</p> : null}
              <p>{uncertainty.reasons.length ? uncertainty.reasons.join(" · ") : uncertainty.obstacle}</p>
              {uncertainty.action === "enter" && enter ? (
                <Button size="xs" variant="outline" onClick={enter}>{uncertainty.label}</Button>
              ) : uncertainty.page !== null ? (
                <Button size="xs" variant="link" className="p-0" onClick={() => onPage(uncertainty.page!)}>
                  {uncertainty.action === "count" ? `Ouvrir la page ${uncertainty.page} pour compter les repères` : uncertainty.label}
                </Button>
              ) : null}
            </div>
          ) : (
            <p>{itemDetailOutcomeLabel(answer)}{answer.quantity ? ` · ${formatItemQuantity(answer.quantity.quantity,
              answer.quantity.unit)}` : ""}{answer.reasonText ? ` — ${answer.reasonText}` : ""}</p>
          )}
          {!hand && !reading?.verifiedMarks?.pages.length && !answer.observations.some(({ page }) => page !== null) &&
            <p>La lecture n’indique aucun emplacement pour ce poste.</p>}
          <ItemDetailLocateMarks key={answer.answerId} projectId={projectId} answerId={answer.answerId}
            locatable={locatableObservations(answer, line.expectedUnit).length > 0} />
        </>
      )}
      {answer && answer.outcome !== "not_found" ? <p className="text-xs text-muted-foreground">Pages cherchées : {formatItemDetailPages(answer.searchedPages)}</p> : null}
      {answer?.unreadablePages.length ? <p className="text-xs text-warning">Pages illisibles : {formatItemDetailPages(answer.unreadablePages)}</p> : null}
      {answer?.anomalies.length ? <p className="text-xs">À vérifier : {answer.anomalies.map((anomaly) => ITEM_ANOMALY_LABELS[anomaly]).join(" · ")}</p> : null}
      <h4 className={heading}>Décisions</h4>
      {earlier ? <p className="text-muted-foreground">Les décisions portent sur la lecture actuelle de ce plan.</p> : (
        <>
          {showPosteDecision && (reading?.decision ? (
            <p>{reading.decision.kind === "accepted" ? "Accepté"
              : `Écarté (${ITEM_SET_ASIDE_REASON_LABELS[reading.decision.reason]}${reading.decision.note ? ` — ${reading.decision.note}` : ""})`}
            {" "}par {who(names, reading.decision.actorId)}, le {formatItemDetailDate(reading.decision.at)}</p>
          ) : <p className="text-muted-foreground">Aucune décision sur ce plan.</p>)}
          {deadEnd ? <p>{deadEndSentence}</p> : null}
        </>
      )}
      {!earlier && answer?.observations.length ? <ObservationsTable observations={answer.observations} selected={selectedObservation}
        onObservation={onObservation} /> : null}
    </>
  );
}

const ROLE_LABELS = { contribution: "Comptée", candidate: "Indice, non compté", alternative: "Autre lecture, non comptée" } as const;

/** The reading's observations: quantity, page (a touch shows it on the plan), role, source and confidence. */
function ObservationsTable({ observations, selected, onObservation }: { observations: readonly ItemDetailObservation[];
  selected: string | null; onObservation: (observation: ItemDetailObservation) => void }) {
  return (
    <div className="space-y-1 pt-1">
      <h4 className="typo-meta">Observations ({observations.length})</h4>
      <div className="overflow-x-auto">
        <table aria-label="Observations" data-register="atelier" className="register-table w-full text-left text-xs">
          <thead>
            <tr>
              <th scope="col">Quantité</th>
              <th scope="col">Page</th>
              <th scope="col">Rôle</th>
              <th scope="col">Source</th>
              <th scope="col">Confiance</th>
            </tr>
          </thead>
          <tbody>
            {observations.map((observation) => (
              <tr key={observation.observationId} aria-current={observation.observationId === selected ? "true" : undefined}
                className={observation.observationId === selected ? "bg-secondary" : undefined}>
                <td data-figure="" className="whitespace-nowrap">
                  {formatItemQuantity(observation.quantity, observation.unit)}
                  {observation.row && (observation.row.quantity !== observation.quantity || observation.row.unit !== observation.unit)
                    ? <span className="block text-muted-foreground">revue : {formatItemQuantity(observation.row.quantity, observation.row.unit)}</span>
                    : null}
                </td>
                <td>
                  {observation.page === null ? "—" : (
                    <Button variant="link" size="xs" className="h-auto p-0 font-mono" aria-pressed={observation.observationId === selected}
                      aria-label={`Page ${observation.page} : ${observation.evidence ?? "observation"}`} onClick={() => onObservation(observation)}>
                      {observation.page}
                    </Button>
                  )}
                </td>
                <td>{ROLE_LABELS[observation.role]}{observation.row?.isExcluded ? " · ligne exclue" : ""}</td>
                <td className="whitespace-normal">{observation.evidence ?? "—"}</td>
                <td>{observation.confidence === null ? "—" : CONFIDENCE_LEVEL_LABELS[quantityConfidence(observation.confidence, [])]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
