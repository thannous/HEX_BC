"use client";

import { useState } from "react";

import { proposeTakeoffPageTriageAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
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
  return source.active && source.kind === "plan" && Boolean(source.plan_set_id && source.file_path) && !source.document_id.startsWith("upload:");
}

/**
 * « Proposer le tri des pages » (TI-663): one explicit request per active plan,
 * never on opening or reloading. The proposal is shown apart from the
 * selection; only « Accepter le tri » writes the pages, and a different
 * selection afterwards is a correction. `availability` is read by the panel when
 * it opens (TI-720), null when it could not be checked.
 */
export function TakeoffPageTriage({ projectId, draft, availability, onChange, save, adopt, disabled, onBusyChange, compact = false }: {
  projectId: string;
  draft: TakeoffPreparation;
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
  const [messages, setMessages] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const active = draft.sources.filter(isTriageable);
  const resume = active.some((source) => source.page_triage?.pages.some(canResumeTriagePage));
  const targets = resume ? active.filter((source) => !source.page_triage || source.page_triage.pages.some(canResumeTriagePage)) : active;
  const quota = targets.some((source) => source.page_triage?.pages.some((page) => page.reason === "quota"));
  const blocked = !availability ? "La disponibilité du tri des pages n’a pas pu être vérifiée. La sélection manuelle reste disponible."
    : availability.status !== "available" ? `${availability.message}${availability.status === "disabled" ? "" : " La sélection manuelle des pages reste disponible."}`
      : draft.processing.level !== "C" ? "Le tri des pages s’applique à l’analyse détaillée. Sélectionnez les pages manuellement."
        : targets.length === 0 ? "Activez au moins un plan du dossier pour proposer un tri de ses pages." : null;
  const busy = progress !== null;
  const triaged = draft.sources.filter((source) => source.page_triage);

  async function propose() {
    setError(null);
    setMessages([]);
    onBusyChange(true);
    const collected: string[] = [];
    try {
      const saved = await save();
      if (saved === null) throw new Error("La préparation n’est pas enregistrée.");
      let revision: number = saved;
      for (const [index, source] of targets.entries()) {
        setProgress({ index: index + 1, total: targets.length, name: source.document_name });
        const result: Proposal = unwrapTakeoffActionResult(await proposeTakeoffPageTriageAction({ projectId, expectedRevision: revision, documentId: source.document_id }));
        adopt(result.state);
        revision = result.state.revision ?? revision;
        const stopped = result.outcome.stop_reason === "quota" || result.outcome.stop_reason === "call_failed";
        const pending = stopped ? targets.slice(index + 1).map((target) => target.document_name) : [];
        collected.push(`${source.document_name} · ${result.outcome.message}`
          + (pending.length ? ` Le tri reste à faire pour ${pending.join(", ")}.` : ""));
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

  if (compact && blocked && triaged.length === 0 && !error && messages.length === 0) {
    return <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">Tri des pages</span> · {blocked}</p>;
  }

  const update = (documentId: string, change: (source: TakeoffPreparationSource) => TakeoffPreparationSource) =>
    onChange({ ...draft, sources: draft.sources.map((source) => source.document_id === documentId ? change(source) : source) });

  return <section aria-label="Tri des pages" className="takeoff-triage">
    <div className="takeoff-triage-head">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium">Tri des pages</p>
        <p className="takeoff-prep-note">Decisions propose le type, le niveau et la zone de chaque page des plans actifs, pour n’analyser que les pages utiles. Rien n’est retiré sans votre acceptation ; une page incertaine reste retenue « À vérifier ». Consommation API Decisions distincte du forfait ChatGPT.</p>
        {/* In the page from the start, even empty, so its first message is announced; under the note, it takes no room. */}
        <div aria-live="polite" className="space-y-1 text-sm">
          {blocked && <p className="text-muted-foreground">{blocked}</p>}
          {progress && <p role="status" className="text-muted-foreground">Tri des pages : document {progress.index} sur {progress.total} · {progress.name}</p>}
          {messages.map((message, index) => <p key={targets[index]?.document_id ?? index} className="text-muted-foreground">{message}</p>)}
          {!busy && !messages.length && quota && <p className="text-warning">Le quota de l’API Decisions était épuisé. Vérifiez le plafond du compte ou du modèle avant de reprendre.</p>}
          {!busy && resume && <p>Les réponses obtenues sont conservées. Seules les pages sans réponse ou modifiées seront envoyées à la reprise.</p>}
          {error && <p className="text-warning">{error} Aucune autre IA n’est sollicitée.</p>}
        </div>
      </div>
      <button type="button" className={buttonVariants({ variant: "outline", className: "h-10 shrink-0" })} disabled={disabled || busy || blocked !== null} onClick={() => void propose()}>
        {busy ? "Tri des pages en cours…" : resume ? "Reprendre le tri des pages" : "Proposer le tri des pages"}
      </button>
    </div>
    {triaged.map((source) => {
      const triage = source.page_triage!;
      const retained = takeoffSourceRetainedPages(source);
      const remaining = triage.pages.filter(canResumeTriagePage).map((page) => page.page);
      return <div key={source.document_id} className="takeoff-triage-source">
        <div className="takeoff-triage-source-head">
          <OneLine as="p" className="flex-1 text-sm font-medium">{source.document_name}</OneLine>
          <Badge variant={triage.accepted ? "success" : "warning"}>{triage.accepted ? "Tri accepté" : "Proposition à accepter"}</Badge>
        </div>
        {source.active && remaining.length > 0 && <p className="takeoff-prep-note">
          {remaining.length === 1 ? "Page à reprendre" : "Pages à reprendre"} · {remaining.join(", ")}
        </p>}
        <div className="takeoff-prep-table table-scroll">
          <table aria-label={`Tri proposé pour ${source.document_name}`} className="register-table takeoff-triage-table">
            {/* Level, zone and confidence are what the triage proposes from: never dropped for room (the table scrolls). */}
            <thead><tr>
              <th scope="col">Page</th><th scope="col">Type</th><th scope="col">Niveau</th>
              <th scope="col">Zone</th><th scope="col" data-figure>Confiance</th>
              <th scope="col">Proposition</th><th scope="col">Statut</th><th scope="col" className="takeoff-prep-actions">Retenue</th>
            </tr></thead>
            <tbody>
              {triage.pages.map((page) => <tr key={page.page}>
                <th scope="row" className="typo-data" aria-label={`Page ${page.page}`}>{page.page}</th>
                <td className="takeoff-triage-text"><OneLine>{page.type ? TAKEOFF_PAGE_TYPE_LABELS[page.type] : "—"}</OneLine></td>
                <td className="takeoff-triage-text"><OneLine>{page.level ?? "—"}</OneLine></td>
                <td className="takeoff-triage-text"><OneLine>{page.zone ?? "—"}</OneLine></td>
                <td data-figure>{page.confidence === null ? "—" : `${Math.round(page.confidence * 100)} %`}</td>
                <td className="takeoff-triage-text"><OneLine>{`${PROPOSAL_LABELS[page.proposal]}${page.reason ? ` (${TAKEOFF_PAGE_TRIAGE_REVIEW_REASON_LABELS[page.reason]})` : ""}`}</OneLine></td>
                <td><span className="takeoff-prep-state"><StateSign kind={STATUS_SIGNS[page.status]} /><OneLine>{STATUS_LABELS[page.status]}</OneLine></span></td>
                <td className="takeoff-prep-actions"><input type="checkbox" className="size-4 align-middle" aria-label={`Retenir la page ${page.page} de ${source.document_name}`} checked={retained.has(page.page)} disabled={disabled || busy} onChange={(event) => update(source.document_id, (current) => setTakeoffSourcePageRetained(current, page.page, event.target.checked))} /></td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <div className="takeoff-triage-source-foot">
          <p className="takeoff-prep-note">L’acceptation écrit les pages retenues et rouvre la confirmation de la pièce. Une page que vous modifiez ensuite reste « Corrigée ».</p>
          <button type="button" className={buttonVariants({ variant: "outline", className: "h-10 shrink-0" })} disabled={disabled || busy} aria-label={`Accepter le tri de ${source.document_name}`} onClick={() => update(source.document_id, acceptTakeoffPageTriage)}>Accepter le tri</button>
        </div>
      </div>;
    })}
  </section>;
}
