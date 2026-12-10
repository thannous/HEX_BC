"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { cancelTakeoffJob, fetchTakeoffActivityCenter, isTakeoffApiError, resubmitTakeoffJob } from "@/lib/takeoff/client";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { fetchItemLine } from "@/lib/takeoff/item-table-client";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { planReviewHref, readPlanReviewProgress, PLAN_REVIEW_RETURN_FILE, PLAN_REVIEW_RETURN_JOB } from "@/lib/takeoff/plan-review-navigation";
import { formatTakeoffObjectives } from "@/lib/takeoff/preparation";
import {
  planReadingState,
  type PlanAttempt,
  type PlanSheet,
  type PlanSheetRow,
  type ReadingProposal,
} from "@/lib/takeoff/plan-sheet";
import { takeoffItemDetailHref, takeoffReviewHref } from "@/lib/takeoff/review-href";
import { HandAnalysisOpenControl } from "./HandAnalysisOpenControl";
import { EntryDialog } from "./item-table/EntryDialog";
import { PlanReadingDialog } from "./PlanReadingDialog";
import { useTakeoffActivityFeed, useFollowTakeoffActivity, viewerOfKey } from "./useTakeoffActivityFeed";
import { TakeoffJobActions, TakeoffJobResumeDetails, type ActionKind } from "./TakeoffJobActions";

const TakeoffPlanLocationDialog = dynamic(() =>
  import("./TakeoffPlanLocationDialog").then((module) => module.TakeoffPlanLocationDialog),
);
const TakeoffItemSendDialog = dynamic(() =>
  import("./item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
);
const date = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
const when = (value: string) => date.format(new Date(value));
const states = {
  succeeded: "Analysé",
  failed: "Échoué",
  running: "En cours",
  canceled: "Arrêté",
  hand: "Mesure à la main",
};

function AttemptDetails({
  projectId,
  viewerKey,
  attempt,
}: {
  projectId: string;
  viewerKey: string;
  attempt: PlanAttempt;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<ActionKind>();
  const [commandError, setCommandError] = useState("");
  const router = useRouter();
  const { data, error, mutate } = useSWR(
    open ? ["suivi-tentative", viewerKey, projectId, attempt.id, attempt.state] : null,
    () => fetchTakeoffActivityCenter(projectId, { jobId: attempt.id, view: "tracking", limit: 1 }),
  );
  const job = data?.jobs.find((j) => j.jobId === attempt.id);
  return (
    <li className="py-2">
      <p>
        {when(attempt.createdAt)} · {states[attempt.state]}
        {attempt.reason && ` · ${attempt.reason}`}
      </p>
      <p>
        {formatTakeoffObjectives(attempt.objective)} ·{" "}
        {attempt.pages.length ? `Pages ${attempt.pages.join(", ")}` : "Toutes les pages retenues"}
        {attempt.choices &&
          (attempt.choices.itemIds ? ` · Postes sélectionnés · ${attempt.itemLabels.join(", ")}` : " · Toute la liste")}
      </p>
      {attempt.choices?.instruction && (
        <p className="whitespace-pre-wrap break-words">Consigne du chiffreur · {attempt.choices.instruction}</p>
      )}
      <Link
        className="underline"
        href={`/dashboard/affaires/${projectId}?view=takeoff&lectureAnalyse=${encodeURIComponent(attempt.requestId ? `request:${attempt.requestId}` : `job:${attempt.id}`)}`}
      >
        Consulter cette lecture
      </Link>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Détails de la lecture</summary>
        {job ? (
          <div>
            {job.model && <p>Modèle · {job.model}</p>}
            {job.reasoningEffort && <p>Effort · {job.reasoningEffort}</p>}
            <p>{job.itemCount} ligne(s) extraite(s)</p>
            <p>Couverture DPGF · {job.coveragePercent === null ? "Non évaluée" : `${job.coveragePercent} %`}</p>
            <TakeoffJobResumeDetails job={job} />
            {(job.resume?.action === "retry_now" || job.canCancel) && (
              <TakeoffJobActions job={job} projectId={projectId} pendingAction={pending} onAction={async (id, kind) => {
                setPending(kind);
                setCommandError("");
                try {
                  if (kind === "resubmit") await resubmitTakeoffJob(id);
                  else await cancelTakeoffJob(id);
                  wakeAnalysisProgress();
                  void mutate();
                  router.refresh();
                } catch (error) {
                  setCommandError(isTakeoffApiError(error) ? error.message : "Impossible de modifier cette tentative.");
                } finally {
                  setPending(undefined);
                }
              }} />
            )}
            {commandError && <p role="alert">{commandError}</p>}
          </div>
        ) : (
          <p>{error ? "Détails indisponibles." : "Chargement…"}</p>
        )}
      </details>
    </li>
  );
}

function Proposal({
  projectId,
  row,
  proposal,
  refresh,
}: {
  projectId: string;
  row: PlanSheetRow;
  proposal: ReadingProposal;
  refresh: () => void;
}) {
  const [line, setLine] = useState<ItemTableResponseLine | null>(null);
  const [message, setMessage] = useState("");
  const partial = row.pageCount === null || proposal.pages.length < row.pageCount;
  const [total, setTotal] = useState("");
  const [verifying, setVerifying] = useState(false);
  const number = Number(total.trim().replace(",", "."));
  async function review() {
    try {
      const current = await fetchItemLine(projectId, proposal.itemId, true);
      if (current.canReview) {
        setLine(current.line);
        setVerifying(partial);
      } else setMessage("Vous n’avez pas accès à la saisie de ce poste.");
    } catch {
      setMessage("La lecture du poste a échoué. Réessayez.");
    }
  }
  const prior = line?.readings.find((r) => r.planKey === row.key);
  return (
    <li>
      {proposal.label} · {proposal.quantity ?? "Quantité à vérifier"} {proposal.unit}
      <span> · Pages {proposal.pages.join(", ")}</span>
      <Link
        className="underline"
        href={takeoffItemDetailHref({
          projectId,
          itemId: proposal.itemId,
          planKey: row.key,
          jobId: proposal.jobId,
          answerId: proposal.id,
        })}
      >
        Vérifier cette lecture du poste
      </Link>
      {proposal.quantity !== null && proposal.unit && (
        <Button variant="link" size="sm" onClick={() => void review()}>
          Retenir cette proposition
        </Button>
      )}
      {line && verifying && (
        <div>
          {prior?.entry && (
            <p>
              Dernière saisie sur ce plan · {prior.entry.quantity} {prior.entry.unit}
            </p>
          )}
          {prior?.answer?.quantity && (
            <p>
              Lecture en vigueur · {prior.answer.quantity.quantity} {prior.answer.quantity.unit}
            </p>
          )}
          <label>
            Total de ce poste sur le plan, toutes pages comprises
            <Input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} />
          </label>
          <p>La proposition porte sur une partie des pages. Incluez les autres pages dans le total à retenir.</p>
          <Button
            size="sm"
            disabled={!total.trim() || !Number.isFinite(number) || number <= 0}
            onClick={() => setVerifying(false)}
          >
            Vérifier le total
          </Button>
        </div>
      )}
      {line && !verifying && proposal.quantity !== null && proposal.unit && (
        <EntryDialog
          projectId={projectId}
          viewScope={{ kind: "plan", planKey: row.key }}
          fixedPlan={row.key}
          values={[{ line, quantity: partial ? number : proposal.quantity, unit: proposal.unit }]}
          initial={{
            planKey: row.key,
            category: "documented_calculation",
            note: `Relecture de ${row.name} · réponse ${proposal.id}`,
          }}
          onClose={() => setLine(null)}
          onRefused={() => false}
          onFinished={(result) => {
            setLine(null);
            setMessage(result.applied.length ? "Quantité enregistrée." : "Le poste a changé. Vérifiez la proposition.");
            refresh();
          }}
        />
      )}
      {message && <p role="status">{message}</p>}
    </li>
  );
}

export function TakeoffPlanSheet({
  projectId,
  viewerKey,
  sheet,
  canLaunch,
  emptyAction,
}: {
  projectId: string;
  viewerKey: string;
  sheet: PlanSheet;
  canLaunch: boolean;
  emptyAction?: React.ReactNode;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [dialog, setDialog] = useState<{ rows: PlanSheetRow[]; openedWith: PlanSheet; title: string; all: boolean } | null>(() => {
    if (!canLaunch) return null;
    const selection = search.get("relire");
    if (selection === "tous" && sheet.rows.length) return { openedWith: sheet, rows: sheet.rows, title: "Tout relire", all: true };
    const requested = search.get("relirePlan");
    const row = sheet.rows.find((plan) => selection ? plan.id === selection : plan.attempts.some((attempt) => attempt.id === requested));
    return row ? { openedWith: sheet, rows: [row], title: "Relancer ce plan", all: false } : null;
  });
  function closeReading() {
    setDialog(null);
    if (search.has("relirePlan") || search.has("relire")) {
      const params = new URLSearchParams(search.toString());
      params.delete("relirePlan");
      params.delete("relire");
      router.replace(`/dashboard/affaires/${projectId}/takeoff${params.size ? `?${params}` : ""}`, { scroll: false });
    }
  }
  const [sending, setSending] = useState<{ jobId: string; name: string; redistribution: boolean } | null>(null);
  const [locating, setLocating] = useState<PlanSheetRow | null>(null);
  const [notice, setNotice] = useState("");
  const table = useRef<HTMLTableElement>(null);
  const [busy, startTransition] = useTransition();
  const activity = useTakeoffActivityFeed({ ...viewerOfKey(viewerKey), projectId });
  useFollowTakeoffActivity({
    state: activity,
    marker: sheet.marker,
    busy,
    refresh: () => startTransition(() => router.refresh()),
  });
  const returned = search.get(PLAN_REVIEW_RETURN_JOB);
  const returnedFile = search.get(PLAN_REVIEW_RETURN_FILE);
  useEffect(() => {
    if (!returned) return;
    const link = Array.from(table.current?.querySelectorAll<HTMLAnchorElement>("a[data-job]") ?? []).find(
      (a) => a.dataset.job === returned && (!returnedFile || a.dataset.file === returnedFile),
    );
    if (!link) return;
    // The dashboard first moves focus to the main landmark, then to the affaire's fragment.
    let restore: number | undefined;
    const navigation = requestAnimationFrame(() => {
      restore = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (link.isConnected && (active === document.body || active?.matches("#dashboard-main-content, #metre")))
          link.focus();
      });
    });
    return () => {
      cancelAnimationFrame(navigation);
      if (restore !== undefined) cancelAnimationFrame(restore);
    };
  }, [returned, returnedFile]);
  return (
    <section className="space-y-4" aria-labelledby="plans-metre-titre">
      <header className="flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold" id="plans-metre-titre">
          Plans du métré
        </h2>
        {canLaunch && sheet.rows.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDialog({ openedWith: sheet, rows: sheet.rows, title: "Tout relire", all: true })}
          >
            Tout relire
          </Button>
        )}
      </header>
      {notice && <p role="status">{notice}</p>}
      {!sheet.rows.length ? (
        <>
          <p>Aucun plan dans le jeu de plans du métré.</p>
          {emptyAction}
        </>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table ref={table} className="sheet-table w-full text-left text-sm" aria-labelledby="plans-metre-titre">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">État</th>
                <th scope="col">Postes à vérifier</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row) => {
                const { effective, failures, running, attempted } = planReadingState(row.attempts);
                const send = row.attempts.find((a) => a.sendAction);
                const title = attempted ? "Relancer ce plan" : "Analyser ce plan";
                const selectionKey = effective ? `job:${effective.id}` : "";
                const review = effective
                  ? planReviewHref({
                      projectId,
                      jobId: effective.id,
                      versionId: effective.versionId,
                      file: effective.anchor,
                      selectionKey,
                      returnQuery: search.toString(),
                    })
                  : null;
                return (
                  <tr key={row.id}>
                    <th scope="row" className="align-top font-medium">
                      {row.name}
                      {sheet.planSetId && <Button variant="link" size="sm" aria-label={`Bâtiment et niveau de ${row.name}`}
                        onClick={() => setLocating(row)}>Bâtiment et niveau</Button>}
                      {row.attempts.length > 0 && (
                        <details className="mt-1 text-xs font-normal">
                          <summary>Tentatives ({row.attempts.length})</summary>
                          <ol className="divide-y">
                            {row.attempts.map((a) => (
                              <AttemptDetails key={a.id} projectId={projectId} viewerKey={viewerKey} attempt={a} />
                            ))}
                          </ol>
                        </details>
                      )}
                    </th>
                    <td className="align-top">
                      {running && <p>En cours</p>}
                      {failures.length > 0 && (
                        <p>
                          Échoué {failures.length} fois · {failures[0].reason}
                        </p>
                      )}
                      {effective ? (
                        <p>Analysé le {when(effective.endedAt ?? effective.createdAt)}</p>
                      ) : (
                        !failures.length && !running && !row.uncertainCoverage && <p>Jamais analysé</p>
                      )}
                      {row.uncertainCoverage && <p>Couverture des anciennes lectures inconnue</p>}
                      {effective?.revision && sheet.revision && sheet.revision > effective.revision && (
                        <p>Réglages modifiés depuis cette analyse</p>
                      )}
                    </td>
                    <td className="align-top">
                      {effective ? (row.pending ?? "Indéterminé") : "—"}
                      {row.proposals.length > 0 && (
                        <details>
                          <summary>Propositions ({row.proposals.length})</summary>
                          <ul>
                            {row.proposals.map((p) => (
                              <Proposal
                                key={p.id}
                                projectId={projectId}
                                row={row}
                                proposal={p}
                                refresh={() => router.refresh()}
                              />
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-2">
                        {review && effective && (
                          <Link
                            className={buttonVariants({ size: "sm", variant: "primary" })}
                            data-job={effective.id}
                            data-file={effective.anchor?.id}
                            href={review}
                            onClick={(event) => {
                              const progress = readPlanReviewProgress(viewerKey, projectId, selectionKey);
                              if (
                                !effective.anchor && progress?.jobId === effective.id &&
                                !event.metaKey &&
                                !event.ctrlKey &&
                                !event.shiftKey &&
                                !event.altKey
                              ) {
                                event.preventDefault();
                                router.push(
                                  planReviewHref({
                                    projectId,
                                    jobId: effective.id,
                                    versionId: effective.versionId,
                                    file: effective.anchor,
                                    selectionKey,
                                    returnQuery: search.toString(),
                                    itemId: progress.itemId,
                                  }),
                                );
                              }
                            }}
                          >
                            Ouvrir le plan
                          </Link>
                        )}
                        {send && (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={
                              send.sendAction === "redistribute"
                                ? `Redistribuer les apports de « ${row.name} »`
                                : `Envoyer ce plan au devis : « ${row.name} »`
                            }
                            onClick={() =>
                              setSending({
                                jobId: send.id,
                                name: row.name,
                                redistribution: send.sendAction === "redistribute",
                              })
                            }
                          >
                            {send.sendAction === "redistribute" ? "Redistribuer" : "Envoyer ce plan au devis"}
                          </Button>
                        )}
                        {canLaunch && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setDialog({ openedWith: sheet, rows: [row], title, all: false })}
                          >
                            {title}
                          </Button>
                        )}
                        {!sheet.handOffered ? null : row.hand?.state === "analysed" && row.hand.job_id ? (
                          <Link
                            className={buttonVariants({ variant: "link", size: "sm" })}
                            href={review ?? takeoffReviewHref({ projectId, jobId: row.hand.job_id })}
                          >
                            Mesurer ce plan à la main
                          </Link>
                        ) : row.hand?.state === "open" ? (
                          <HandAnalysisOpenControl
                            projectId={projectId}
                            plan={row.hand}
                            onOpened={({ jobId }) => router.push(takeoffReviewHref({ projectId, jobId }))}
                          />
                        ) : (
                          <span>
                            <Button variant="link" size="sm" disabled>
                              Mesurer ce plan à la main
                            </Button>
                            <span className="block text-xs">
                              {row.hand?.reason ?? "Mesure à la main indisponible pour ce plan."}
                            </span>
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {locating && sheet.planSetId && (
        <TakeoffPlanLocationDialog open setId={sheet.planSetId} fileId={locating.id} documentName={locating.name}
          onOpenChange={(open) => { if (!open) setLocating(null); }} onSaved={() => router.refresh()} />
      )}
      {sending && (
        <TakeoffItemSendDialog
          open
          jobId={sending.jobId}
          planName={sending.name}
          viewerKey={viewerKey}
          redistributionOnly={sending.redistribution}
          onOpenChange={(open) => {
            if (!open) setSending(null);
          }}
          onSent={() => router.refresh()}
        />
      )}
      {dialog && (
        <PlanReadingDialog
          {...dialog}
          projectId={projectId}
          sheet={sheet}
          onClose={closeReading}
          onDone={(message) => {
            closeReading();
            setNotice(message);
            router.refresh();
          }}
        />
      )}
    </section>
  );
}
