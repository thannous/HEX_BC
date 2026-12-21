"use client";

import { useId, useState } from "react";

import { proposeTakeoffPageTriageAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { LocalSheetRanking } from "@/components/takeoff/LocalSheetRanking";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import type { TakeoffPageTriageAvailability } from "@/components/takeoff/useTakeoffPreparation";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import {
  acceptTakeoffPageTriage,
  canResumeTriagePage,
  setTakeoffSourcePageRetained,
  TAKEOFF_PAGE_TRIAGE_REVIEW_REASON_LABELS,
  TAKEOFF_PAGE_TYPE_LABELS,
  takeoffSourceRetainedPages,
  type TakeoffPageTriagePage,
} from "@/lib/takeoff/page-triage";
import type { TakeoffPreparation, TakeoffPreparationSource } from "@/lib/takeoff/preparation";

type Proposal = Extract<Awaited<ReturnType<typeof proposeTakeoffPageTriageAction>>, { ok: true }>["data"];

const PROPOSAL_LABELS: Record<TakeoffPageTriagePage["proposal"], string> = { exclude: "À écarter", keep: "À garder", review: "À vérifier" };
const STATUS_LABELS: Record<TakeoffPageTriagePage["status"], string> = { proposed: "Proposée", to_review: "À vérifier", corrected: "Corrigée" };
// A proposed or doubtful page still waits for the estimator; a corrected one is his own choice.
const STATUS_SIGNS: Record<TakeoffPageTriagePage["status"], StateSignKind> = { proposed: "proposed", to_review: "proposed", corrected: "manual" };

function isTriageable(source: TakeoffPreparationSource) {
  return source.kind === "plan" && Boolean(source.plan_set_id && source.file_path) && !source.document_id.startsWith("upload:");
}

/**
 * « Proposer le tri des pages » (TI-663): one explicit request per active plan,
 * never on opening or reloading. The proposal is shown apart from the
 * selection; only « Accepter le tri » writes the pages, and a different
 * selection afterwards is a correction. `availability` is read by the panel when
 * it opens (TI-720), null when it could not be checked.
 */
export function TakeoffPageTriage({ projectId, draft, selectedIds, availability, onChange, save, adopt, disabled, onBusyChange, compact = false }: {
  projectId: string;
  draft: TakeoffPreparation;
  /** A relaunch can leave plans active in the draft while skipping them for this request. */
  selectedIds?: ReadonlySet<string>;
  availability: TakeoffPageTriageAvailability | null;
  onChange: (draft: TakeoffPreparation) => void;
  save: () => Promise<number | null>;
  adopt: (state: Proposal["state"]) => void;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  /** One line when the triage cannot be proposed and none is shown (the page's advanced settings). */
  compact?: boolean;
}) {
  const [progress, setProgress] = useState<{ index: number; total: number; name: string } | null>(null);
  const billingId = useId();
  const [messages, setMessages] = useState<Array<{ id: string; text: string; problem: string | null }>>([]);
  const [error, setError] = useState<string | null>(null);

  // A finished plan can have new level or zone candidates after a scope edit.
  // Only the server can prove which page requests still match the saved answers.
  // Keep the local ranking mounted across selection edits. Only the active, in-scope copies can start a read.
  const plans = draft.sources.filter(isTriageable).map(source =>
    selectedIds && !selectedIds.has(source.document_id) && source.active ? { ...source, active: false } : source);
  const active = plans.filter((source) => source.active);
  const resume = active.some((source) => source.page_triage?.pages.some(canResumeTriagePage));
  const quota = active.some((source) => source.page_triage?.pages.some((page) => page.reason === "quota"));
  const blocked = !availability ? "La disponibilité du tri des pages n’a pas pu être vérifiée. La sélection manuelle reste disponible."
    : availability.status !== "available" ? `${availability.message}${availability.status === "disabled" ? "" : " La sélection manuelle des pages reste disponible."}`
      : draft.processing.level !== "C" ? "Le tri des pages s’applique à l’analyse détaillée. Sélectionnez les pages manuellement."
        : active.length === 0 ? "Activez au moins un plan du dossier pour proposer un tri de ses pages." : null;
  const busy = progress !== null;
  const triaged = draft.sources.filter(source => source.page_triage && (!selectedIds || selectedIds.has(source.document_id)));

  const pages = active.flatMap((source) => source.page_triage?.pages ?? []);
  const pendingPages = pages.filter(canResumeTriagePage).length;
  const kept = pages.length - pendingPages;
  const unstarted = active.filter((source) => !source.page_triage).length;
  const problem = messages.find((message) => message.problem)?.problem;

  async function propose() {
    setError(null);
    setMessages([]);
    onBusyChange(true);
    const collected: typeof messages = [];
    try {
      const saved = await save();
      if (saved === null) throw new Error("La préparation n’est pas enregistrée.");
      let revision: number = saved;
      for (const [index, source] of active.entries()) {
        setProgress({ index: index + 1, total: active.length, name: source.document_name });
        const result: Proposal = unwrapTakeoffActionResult(await proposeTakeoffPageTriageAction({ projectId, expectedRevision: revision, documentId: source.document_id }));
        adopt(result.state);
        revision = result.state.revision ?? revision;
        const stopped = result.outcome.stop_reason === "quota" || result.outcome.stop_reason === "call_failed";
        const pending = stopped ? active.slice(index + 1).map((target) => target.document_name) : [];
        collected.push({
          id: source.document_id,
          text: `${source.document_name} · ${result.outcome.message}`
            + (pending.length ? ` Documents non vérifiés lors de ce passage · ${pending.join(", ")}.` : ""),
          problem: result.outcome.stop_reason && result.outcome.stop_reason !== "quota" ? result.outcome.message : null,
        });
        setMessages([...collected]);
        if (stopped) break;
      }
    } catch (cause) {
      setError(cause instanceof TakeoffActionError ? cause.message : "Le tri des pages a échoué. Votre sélection est conservée ; continuez manuellement.");
    } finally {
      setProgress(null);
      onBusyChange(false);
    }
  }

  const compactReason = compact && blocked && !triaged.length && !error && !messages.length ? blocked : null;

  const update = (documentId: string, change: (source: TakeoffPreparationSource) => TakeoffPreparationSource) =>
    onChange({ ...draft, sources: draft.sources.map((source) => source.document_id === documentId ? change(source) : source) });

  return <section aria-label="Tri des pages" className="takeoff-triage min-w-0 grid-cols-1">
    {compactReason ? (
      <Disclosure label="Tri automatique indisponible" className="text-xs text-muted-foreground" contentClassName="border-0 pt-1">
        <p>{compactReason}</p>
      </Disclosure>
    ) : <div className="takeoff-triage-head min-w-0">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium">Tri des pages</p>
        <div aria-live="polite" aria-atomic="true" className="space-y-1 text-sm [overflow-wrap:anywhere]">
          {blocked && <p className="text-muted-foreground">{blocked}</p>}
          {progress && <p>Document {progress.index} sur {progress.total} · {progress.name}</p>}
          {!busy && quota && <p className="font-medium text-warning">Quota épuisé. Vérifiez le plafond avant de reprendre.</p>}
          {!busy && resume && <p>{kept} réponse{kept > 1 ? "s" : ""} conservée{kept > 1 ? "s" : ""} · {pendingPages} page{pendingPages > 1 ? "s" : ""} à reprendre
            {unstarted > 0 && ` · ${unstarted} document${unstarted > 1 ? "s" : ""} à traiter`}</p>}
          {!busy && !resume && messages.length > 0 && !problem && !error && <p>Tri terminé. Vérifiez les pages à retenir.</p>}
          {!busy && problem && <p className="text-warning">{problem}</p>}
          {error && <p className="text-warning">{error} Aucune autre IA n’est sollicitée.</p>}
        </div>
        <p id={billingId} className="takeoff-prep-note">
          {selectedIds && active.length > 0 && `Le tri porte sur ${active.length} plan${active.length === 1 ? "" : "s"} du lancement, même en cas de filtre. `}
          <span>API Decisions facturée séparément du forfait ChatGPT.</span>
        </p>
      </div>
      <button type="button" aria-describedby={billingId} className={buttonVariants({ variant: resume ? "primary" : "outline", className: "h-10 max-w-full whitespace-normal" })}
        disabled={disabled || busy || blocked !== null} onClick={() => void propose()}>
        {busy ? "Tri des pages en cours…" : resume ? "Reprendre le tri" : "Proposer le tri des pages"}
      </button>
    </div>}
    {plans.length > 0 && <LocalSheetRanking
      key={JSON.stringify([projectId, plans.map((s) => [s.document_id, s.source_version])])}
      projectId={projectId} sources={plans} disabled={disabled || busy}
      canEdit={id => !selectedIds || selectedIds.has(id) || draft.sources.some(s => s.document_id === id && !s.active && !s.alternate_of)}
      retain={(id, page, checked, count) => update(id, (source) => ({
        ...setTakeoffSourcePageRetained({ ...source, page_count: count }, page, checked),
        page_count: source.page_count, pages_before_deduplication: undefined,
      }))} />}
    {!compactReason && <Disclosure label="Détails du tri" contentClassName="space-y-2 text-sm [overflow-wrap:anywhere]">
      {messages.map(({ id, text }) => <p key={id}>{text}</p>)}
      {!messages.length && quota && <p>Vérifiez le plafond du compte ou du modèle avant de reprendre.</p>}
      <p className="takeoff-prep-note">Decisions propose le type, le niveau et la zone de chaque page des plans actifs.
        La reprise envoie les pages sans réponse ou modifiées. Les pages incertaines restent sélectionnées.</p>
      <p className="takeoff-prep-note">Accepter le tri met à jour la sélection et demande de confirmer à nouveau le document.
        Toute page modifiée ensuite porte la mention « Corrigée ».</p>
    </Disclosure>}
    {!compact && triaged.map(source => <TriagedPages key={source.document_id} source={source} disabled={disabled || busy}
      onUpdate={next => update(source.document_id, () => next)} />)}
  </section>;
}

/** The legacy dialog and the plan row both edit the actual draft selection. */
export function TriagedPages({ source, disabled, inline, onUpdate }: {
  source: TakeoffPreparationSource;
  disabled: boolean;
  inline?: boolean;
  onUpdate: (next: TakeoffPreparationSource) => void;
}) {
  const triage = source.page_triage;
  if (!triage) return null;
  const retained = takeoffSourceRetainedPages(source);
  const remaining = triage.pages.filter(canResumeTriagePage).map((page) => page.page);
  return <div key={source.document_id} className="takeoff-triage-source min-w-0 grid-cols-1">
    <div className="takeoff-triage-source-head">
      {!inline && <OneLine as="p" className="flex-1 text-sm font-medium">{source.document_name}</OneLine>}
      <Badge variant={triage.accepted ? "success" : "warning"}>{triage.accepted ? "Tri accepté" : "Proposition à accepter"}</Badge>
    </div>
    <Disclosure defaultOpen={triage.pages.length <= 3} contentClassName="space-y-2 text-sm"
      label={`Sélection actuelle · ${retained.size} sur ${triage.page_count} retenue${retained.size > 1 ? "s" : ""}`}>
      {source.active && remaining.length > 0 && <p className="takeoff-prep-note">
        {remaining.length === 1 ? "Page à reprendre" : "Pages à reprendre"} · {remaining.join(", ")}
      </p>}
      <div className="takeoff-prep-table table-scroll max-h-80 min-w-0" tabIndex={0} role="region" aria-label={`Sélection des pages de ${source.document_name}`}>
        <table aria-label={`Tri proposé pour ${source.document_name}`} className="register-table takeoff-triage-table">
          {/* Level, zone and confidence are what the triage proposes from: never dropped for room (the table scrolls). */}
          <thead className="sticky top-0 z-10 bg-surface"><tr>
            <th scope="col" data-sticky="start">Page</th><th scope="col">Type</th><th scope="col">Niveau</th>
            <th scope="col">Zone</th><th scope="col" data-figure>Confiance</th>
            <th scope="col">Proposition</th><th scope="col">Statut</th><th scope="col" data-sticky="end" className="takeoff-prep-actions">Retenue</th>
          </tr></thead>
          <tbody>
            {triage.pages.map((page) => <tr key={page.page}>
              <th scope="row" data-sticky="start" className="typo-data" aria-label={`Page ${page.page}`}>{page.page}</th>
              <td className="takeoff-triage-text"><OneLine>{page.type ? TAKEOFF_PAGE_TYPE_LABELS[page.type] : "—"}</OneLine></td>
              <td className="takeoff-triage-text"><OneLine>{page.level ?? "—"}</OneLine></td>
              <td className="takeoff-triage-text"><OneLine>{page.zone ?? "—"}</OneLine></td>
              <td data-figure>{page.confidence === null ? "—" : `${Math.round(page.confidence * 100)} %`}</td>
              <td className="takeoff-triage-text"><OneLine>{`${PROPOSAL_LABELS[page.proposal]}${page.reason ? ` (${TAKEOFF_PAGE_TRIAGE_REVIEW_REASON_LABELS[page.reason]})` : ""}`}</OneLine></td>
              <td><span className="takeoff-prep-state"><StateSign kind={STATUS_SIGNS[page.status]} /><OneLine>{STATUS_LABELS[page.status]}</OneLine></span></td>
              <td data-sticky="end" className="takeoff-prep-actions"><input type="checkbox" className="size-5 align-middle" aria-label={`Retenir la page ${page.page} de ${source.document_name}`} checked={retained.has(page.page)} disabled={disabled} onChange={(event) => onUpdate(setTakeoffSourcePageRetained(source, page.page, event.target.checked))} /></td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </Disclosure>
    <div className="takeoff-triage-source-foot">
      <p className="takeoff-prep-note">{!triage.accepted && <span className="block font-medium">Accepter remplace la sélection. Corrigez-la ensuite.</span>}{triage.pages.filter((page) => page.proposal === "exclude").length} à écarter · {triage.pages.filter((page) => page.proposal === "review").length} à vérifier</p>
      <button type="button" className={buttonVariants({ variant: "outline", className: "h-10 shrink-0" })} disabled={disabled} aria-label={`Accepter le tri de ${source.document_name}`} onClick={() => onUpdate(acceptTakeoffPageTriage(source))}>Accepter le tri</button>
    </div>
  </div>;
}
