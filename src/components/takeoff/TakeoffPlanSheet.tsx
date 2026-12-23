"use client";
import { useContext, useEffect, useId, useRef, useState, useTransition } from "react";
import { FileText, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import styles from "./TakeoffPlanSheet.module.css";
import Link from "next/link";
import { Disclosure } from "@/components/ui/disclosure";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import { Button, buttonVariants } from "@/components/ui/button";
import { PARIS_SHORT_DAY_FORMAT } from "@/lib/format/fr";
import { useLastReviewedPlan } from "./last-reviewed-plan";
import { planSheetView, setPlanSheetView, planReviewHref, readPlanReviewProgress, PLAN_REVIEW_RETURN_FILE, PLAN_REVIEW_RETURN_JOB } from "@/lib/takeoff/plan-review-navigation";
import {
  type PlanSheet,
  type PlanSheetRow,
} from "@/lib/takeoff/plan-sheet";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { HandAnalysisOpenControl } from "./HandAnalysisOpenControl";
import { afterRouteFocus } from "./return-focus";
import { PlanReadingProposal } from "./PlanReadingProposal";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { objectSheetHref } from "@/lib/takeoff/object-reading/href";
import { recoveryLabel } from "@/lib/takeoff/reading-recovery";
import { planReviewRows, visiblePlanRows } from "@/lib/takeoff/plan-sheet-review";
import { useAffaireFinds } from "./item-table/useAffaireFinds";
import { PlanSheetHeader } from "./PlanSheetHeader";
import { TakeoffEstimateOutline } from "./TakeoffEstimateOutline";
import { PlanSheetMenu } from "./PlanSheetMenu";
import { PlanAttemptHistory } from "./PlanAttemptHistory";
import { TakeoffZoneShown } from "./takeoff-zone-shown";
import { launchProfileAction } from "@/lib/takeoff/launch-profile";
import { WaitingReading } from "./WaitingReading";
import { PlanReadingDialog } from "./PlanReadingDialog";
import { useTakeoffActivityFeed, useFollowTakeoffActivity, viewerOfKey } from "./useTakeoffActivityFeed";

const TakeoffPlanLocationDialog = dynamic(() =>
  import("./TakeoffPlanLocationDialog").then((module) => module.TakeoffPlanLocationDialog),
);
const TakeoffItemSendDialog = dynamic(() =>
  import("./item-send/TakeoffItemSendDialog").then((module) => module.TakeoffItemSendDialog),
);
const when = (value: string) => PARIS_SHORT_DAY_FORMAT.format(new Date(value));
// Filtering the sheet is local. Keep the server-rendered list link in step without reloading the affaire.
export function PlanSheetItemsLink({ href, children, className }: { href: string; children: React.ReactNode; className: string }) {
  const search = useSearchParams();
  const url = new URL(href, "https://mergeone.invalid");
  setPlanSheetView(url.searchParams, planSheetView(search));
  return <NavigationLink href={url.pathname + url.search + url.hash} className={className}>{children}</NavigationLink>;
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
  const zoneShown = useContext(TakeoffZoneShown);
  const { mutate } = useSWRConfig();
  const [dialog, setDialog] = useState<{ rows: PlanSheetRow[]; openedWith: PlanSheet; title: string; all: boolean } | null>(() => {
    if (!canLaunch) return null;
    const selection = search.get("relire");
    if (selection === "tous" && sheet.rows.length) return { openedWith: sheet, rows: sheet.rows, title: "Tout relire", all: true };
    const requested = search.get("relirePlan");
    const row = sheet.rows.find((plan) => selection ? plan.id === selection : plan.attempts.some((attempt) => attempt.id === requested));
    if (search.get("reprendre") === "1" && !row?.attempts.some(a => a.recovery?.jobId === requested)) return null;
    return row ? { openedWith: sheet, rows: [row], title: "Relancer ce plan", all: false } : null;
  });
  function closeReading() {
    setDialog(null);
    if (search.has("relirePlan") || search.has("relire")) {
      const params = new URLSearchParams(search.toString());
      params.delete("relirePlan");
      params.delete("reprendre");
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
  const [historyId, setHistoryId] = useState<string | null>(null);
  const historyRow = sheet.rows.find((row) => row.id === historyId);
  const items = sheet.reviewList?.items ?? sheet.items;
  const listRevisionId = sheet.reviewList?.revisionId ?? sheet.listRevisionId;
  const hasListReadings = sheet.rows.some((row) => row.attempts.some((a) => a.listRevisionId && a.state === "succeeded"));
  // An older list reading can still have notices when ordering from the current list is unavailable.
  const finds = useAffaireFinds(viewerKey, projectId, hasListReadings ? listRevisionId ?? "historical" : null,
    sheet.marker ?? sheet.predecessor);
  const plans = planReviewRows(sheet, finds.error ? [] : finds.data?.notices ?? []);
  const { filter, sort } = planSheetView(search);
  const displayed = visiblePlanRows(plans, filter, sort);
  const activeButton = useRef<HTMLButtonElement>(null);
  function changeView(next: Partial<ReturnType<typeof planSheetView>>) {
    const url = new URL(window.location.href);
    // Two gestures can arrive before Next renders the first replaceState. Merge with the live URL.
    setPlanSheetView(url.searchParams, { ...planSheetView(url.searchParams), ...next });
    window.history.replaceState(null, "", url);
  }

  function handReviewHref(jobId: string) {
    return planReviewHref({ projectId, jobId, selectionKey: `job:${jobId}`, returnQuery: search.toString() });
  }

  const last = useLastReviewedPlan(viewerKey, projectId);
  const resume = last && plans.find(({ row, effective }) => effective
    ? effective.id === last.jobId && (effective.anchor?.id ?? null) === last.fileId
    : sheet.handOffered && row.hand?.state === "analysed" && row.hand.job_id === last.jobId && !last.fileId);
  const resumeHref = last && resume && planReviewHref({
    projectId, jobId: last.jobId, versionId: resume.effective?.versionId, file: resume.effective?.anchor,
    itemId: last.itemId, selectionKey: `job:${last.jobId}`, returnQuery: search.toString(),
  });
  const canLaunchPrepared = canLaunch && sheet.rows.some((row) => row.confirmed);
  const readingHintId = useId();
  const outlineRequest = sheet.held?.requestId ?? sheet.outlineRequestId;
  // A launch waiting on its payer is already prepared. The header still links to the settings.
  const waitingForProfile = Boolean(launchProfileAction(sheet.held?.reason?.code));
  const showReadingHint = !waitingForProfile && !canLaunchPrepared && displayed.some(({ row, effective }) =>
    !effective && !row.attempts.some((attempt) => attempt.sendAction));
  const returned = search.get(PLAN_REVIEW_RETURN_JOB);
  const returnedFile = search.get(PLAN_REVIEW_RETURN_FILE);
  useEffect(() => {
    if (!returned || (filter === "alerts" && finds.isLoading)) return;
    const link = Array.from(table.current?.querySelectorAll<HTMLAnchorElement>("a[data-job]") ?? []).find(
      (a) => a.dataset.job === returned && (!returnedFile || a.dataset.file === returnedFile),
    );
    // A completed plan can leave the filtered list while its review is open.
    const target = link ?? (filter === "all" ? null : activeButton.current);
    if (!target) return;
    // The dashboard first moves focus to the main landmark, then to the affaire's fragment.
    return afterRouteFocus("#dashboard-main-content, #metre", (focusOnLanding) => {
      if (target.isConnected && focusOnLanding) target.focus();
    });
  }, [returned, returnedFile, filter, finds.isLoading]);
  return (
    <section className="journey-panel @container space-y-4 pt-4 [&>p]:px-cell-edge [&>a]:mx-cell-edge [&>a:last-child]:mb-4 [&>p:last-child]:pb-4" aria-labelledby="plans-metre-titre">
      <PlanSheetHeader plans={plans} listSize={listRevisionId ? items.length : null} filter={filter} sort={sort}
        onFilter={(filter) => changeView({ filter })} onSort={(sort) => changeView({ sort })}
        activeButton={activeButton} checking={finds.isLoading} onRetry={finds.error ? () => void finds.mutate() : undefined}
        resume={resume && resumeHref ? { plan: resume, href: resumeHref,
          item: items.find((item) => item.id === last?.itemId)?.label } : undefined}
        onReadAll={canLaunchPrepared
          ? () => setDialog({ openedWith: sheet, rows: sheet.rows, title: "Tout relire", all: true }) : undefined} />
      {(outlineRequest || sheet.predecessor) && <div className="mx-cell-edge">
        <TakeoffEstimateOutline projectId={projectId} viewerKey={viewerKey} revision={sheet.marker ?? undefined} checksOnSheet
          initiallyOpen={search.get("structureDevis") === "1"}
          target={outlineRequest ? { kind: "request", id: outlineRequest } : { kind: "job", id: sheet.predecessor! }} />
      </div>}
      {!!sheet.automaticChecks?.length && <div className="mx-cell-edge rounded-control border border-warning p-4 text-sm">
        <Disclosure label="Repères à recouper entre les vues" count={sheet.automaticChecks.length}>
          <ul className="divide-y">
            {sheet.automaticChecks.map((check, index) => <li key={index} className="space-y-1 py-2 wrap-anywhere">
              <strong>{check.tag} · {check.reasons.join(" · ")}</strong>
              {check.sources.map((source, i) => <p key={i} className="text-xs text-muted-foreground">{source}</p>)}
            </li>)}
          </ul>
        </Disclosure>
      </div>}
      {sheet.held && !zoneShown && <div className="px-cell-edge">
        <Alert variant="warning" role="group" aria-label="Métré en attente" className="gap-4">
          <AlertTitle className="mb-1 text-foreground">Métré en attente</AlertTitle>
          <WaitingReading projectId={projectId} requestId={sheet.held.requestId}
            held={sheet.held} waiting={null} onRequestChanged={() => router.refresh()} />
        </Alert>
      </div>}
      {!waitingForProfile && sheet.rows.length > 0 && (!canLaunch || sheet.rows.some((row) => !row.confirmed)) && (emptyAction ??
        (sheet.canPrepare && <Link className={buttonVariants({ variant: "primary" })}
          href={affaireTakeoffZoneHref(projectId, { openOptions: true })}>Préparer le métré</Link>))}
      {search.get("reprendre") === "1" && !dialog && !notice && <p role="alert">
        Reprise indisponible. Vérifiez la dernière lecture et les réglages de ce plan avant de le relire.
      </p>}
      {notice && <p role="status">{notice}</p>}
      {!sheet.rows.length ? (
        <>
          <p>Aucun plan dans ce jeu.</p>
          {emptyAction}
        </>
      ) : !displayed.length ? (
        <p role="status" className="pb-4 text-sm text-muted-foreground">
          {filter === "pending" ? "Aucun plan avec des postes à vérifier."
            : finds.isLoading ? "Vérification des correspondances…"
            : finds.error ? "Vérification incomplète." : "Aucune anomalie signalée."}{" "}
          <Button size="sm" variant="link" onClick={() => changeView({ filter: "all" })}>Voir tous les plans</Button>
        </p>
      ) : (
        <div className={styles.frame}>
          {showReadingHint && (
            <p id={readingHintId} className="px-cell-edge pb-2 text-sm text-muted-foreground">
              {sheet.canPrepare || emptyAction ? "La lecture attend la préparation du métré." : "La lecture est réservée aux membres habilités."}
            </p>
          )}
          <table ref={table} className="sheet-table w-full table-fixed text-left text-sm" aria-labelledby="plans-metre-titre"
            aria-describedby={showReadingHint ? readingHintId : undefined}>
            <thead className="border-y border-border-subtle text-xs">
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">État</th>
                <th className="w-40 text-center" scope="col">Postes à vérifier</th>
                <th className="w-60 text-right" scope="col">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {displayed.map(({ row, effective, failures, running, attempted, mismatch, incomplete, outdated }) => {
                const send = row.attempts.find((a) => a.sendAction);
                const recovery = failures[0]?.recovery;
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
                    <th scope="row" className="font-normal">
                      <div className="flex items-start gap-2">
                        <FileText aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0">
                          <span className="font-semibold">{row.location || row.name}</span>
                          {row.location && row.location !== row.name && <p title={row.name} className="line-clamp-2 text-xs text-muted-foreground">{row.name}</p>}
                        </div>
                      </div>
                    </th>
                    <td className="space-y-1 text-xs text-muted-foreground">
                      <div className="flex flex-wrap items-center gap-2">
                      {running && <Badge variant="info" dot>{row.attempts.find(attempt => attempt.state === "running")?.stage ?? "En cours"}</Badge>}
                      {!running && failures.length > 0 && (
                        <p className="font-medium text-danger">
                          {failures[0].reason || failures[0].stage || "Lecture interrompue"}
                        </p>
                      )}
                      {effective ? (
                        <Badge variant="success" dot>Analysé le {when(effective.endedAt ?? effective.createdAt)}</Badge>
                      ) : (
                        !failures.length && !running && !row.uncertainCoverage && <Badge>Jamais analysé</Badge>
                      )}
                      {outdated && <span title="Réglages modifiés depuis cette analyse">
                        <SlidersHorizontal aria-hidden className="size-4" />
                        <span className="sr-only">Réglages modifiés depuis cette analyse</span>
                      </span>}
                      </div>
                      {row.uncertainCoverage && <p>Couverture des anciennes lectures inconnue</p>}
                      {mismatch && (
                        <p className="flex items-start gap-1 font-medium text-warning">
                          <TriangleAlert className="size-4 shrink-0" aria-hidden />
                          <span>
                            <span className="sr-only">Liste à contrôler · </span>
                            {mismatch.missing}/{mismatch.total} {mismatch.missing === 1 ? "poste non trouvé" : "postes non trouvés"}
                            {" · "}<span className="inline-block">{mismatch.outside} hors liste</span>
                          </span>
                        </p>
                      )}
                      {incomplete && <p className="font-medium text-warning">Relevé des ouvrages hors liste incomplet</p>}
                    </td>
                    <td className="text-center">
                      <span aria-hidden className="mr-2 text-xs text-muted-foreground @[52rem]:hidden">Postes à vérifier</span>
                      {effective && row.pending !== null && row.pending > 0 ? (
                        <Badge variant="info" className="min-w-8 font-semibold tabular-nums">{row.pending}</Badge>
                      ) : (
                        <span className="text-muted-foreground">{effective ? (row.pending ?? "Indéterminé") : "—"}</span>
                      )}
                      {row.proposals.length > 0 && (
                        <Disclosure label={`Propositions (${row.proposals.length})`} className="mt-1 text-left text-xs [&>button]:text-xs">
                          <ul className="divide-y [&>li]:py-2 [&_button]:whitespace-normal">
                            {row.proposals.map((p) => (
                              <PlanReadingProposal
                                key={p.id}
                                projectId={projectId}
                                row={row}
                                proposal={p}
                                refresh={() => {
                                  void mutate((key) => Array.isArray(key) && (
                                    (key[0] === "item-table" && key[1] === viewerKey && key[2] === projectId) ||
                                    (key[0] === "item-history" && key[1] === projectId && key[2] === p.itemId)));
                                  router.refresh();
                                }}
                              />
                            ))}
                          </ul>
                        </Disclosure>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1 @[52rem]:justify-end">
                        {review && effective && (
                          <Link
                            className={buttonVariants({ size: "sm", variant: "outline", className: "pointer-coarse:min-h-11" })}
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
                        {canLaunchPrepared && (!review || recovery) && !running && (
                          <Button variant="outline" size="sm" className="pointer-coarse:min-h-11"
                            onClick={() => setDialog({ openedWith: sheet, rows: [row], title, all: false })}>
                            {recovery ? recoveryLabel(recovery) : title}
                          </Button>
                        )}
                        {sheet.handOffered && row.hand?.state === "open" && (
                          <HandAnalysisOpenControl projectId={projectId} className="max-w-full whitespace-normal"
                            plan={row.hand} onOpened={({ jobId }) => router.push(handReviewHref(jobId))} />
                        )}
                        <PlanSheetMenu row={row}
                          onLocate={sheet.planSetId ? () => setLocating(row) : undefined}
                          onHistory={row.attempts.length ? () => setHistoryId(row.id) : undefined}
                          onRead={canLaunchPrepared && (review || running)
                            ? () => setDialog({ openedWith: sheet, rows: [row], title, all: false }) : undefined}
                          readLabel={title}
                          handHref={sheet.handOffered && row.hand?.state === "analysed" && row.hand.job_id
                            ? review ?? handReviewHref(row.hand.job_id) : null}
                          handDisabled={sheet.handOffered && row.hand?.state !== "open"}
                          objectsHref={sheet.objectsOffered ? objectSheetHref(projectId, row.id) : null}
                          send={send?.sendAction ? { kind: send.sendAction, open: () => setSending({
                            jobId: send.id, name: row.name, redistribution: send.sendAction === "redistribute",
                          }) } : undefined} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {historyRow && <PlanAttemptHistory row={historyRow} viewerKey={viewerKey} projectId={projectId}
        onClose={() => setHistoryId(null)} />}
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
