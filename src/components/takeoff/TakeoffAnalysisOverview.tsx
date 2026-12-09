"use client";

import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import useSWR from "swr";

import { HAND_ANALYSIS_ITEM_STATE, HAND_ANALYSIS_NAME } from "@/lib/takeoff/hand-analysis-contracts";
import { COUNT_FORMAT, QUANTITY_FORMAT } from "@/lib/format/fr";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { OneLine } from "@/components/ui/one-line";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { StackedBar } from "@/components/ui/stacked-bar";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import {
  takeoffAnalysisSettingsSchema, takeoffPreparationStepHref, type TakeoffAnalysisPreparation, type TakeoffAnalysisReview,
  type TakeoffAnalysisSettings, type TakeoffPreparationStep,
} from "@/lib/takeoff/analysis-settings-contract";
import { analysisPointReturnQuery, atelierAnalysisPointHref, takeoffAnalysisSelectionKey,
  TAKEOFF_ANALYSIS_PARAM, TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import { getBusinessLevelLabel } from "@/lib/takeoff/job-list-labels";
import { fetchItemLine } from "@/lib/takeoff/item-table-client";
import { formatTakeoffObjectives } from "@/lib/takeoff/preparation";
import { PLAN_REVIEW_RETURN_JOB, planReviewHref, readPlanReviewProgress } from "@/lib/takeoff/plan-review-navigation";
import { describeTakeoffLaunchReasonWithKey } from "@/lib/takeoff/launch-request";
import type { TakeoffRequestActivity } from "@/lib/takeoff/request-activity-contracts";
import { takeoffDpgfExceptionsHref, takeoffReviewHref } from "@/lib/takeoff/review-href";
import { cn } from "@/lib/utils";

import { TakeoffAssumeControls } from "./TakeoffAssumeControls";
import { shownTakeoffReading, takeoffReadings, type StandaloneJob, type TakeoffReading } from "./TakeoffAnalysisOverviewReadings";
import { TakeoffLaunchCancelControl } from "./TakeoffLaunchCancelControl";
import { TakeoffPlanReviewChooser } from "./TakeoffPlanReviewChooser";
import { isTakeoffReadRefusal } from "./useTakeoffRequestActivity";

import "./takeoff-analysis-overview.css";

const historyDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
const readingDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" });

const BASIS_LABELS = {
  dimensioned: "Cotes explicites",
  calibrated: "Échelle par calibration",
  documented: "Comptage ou quantités documentaires",
  documentary_evidence: "Cotes et preuves du dossier",
} as const;

function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

function Details({ label, title, date, children }: { label: string; title: string; date: string; children: ReactNode }) {
  return (
    <Sheet>
      <SheetTrigger render={<Button variant="link" size="sm" className="h-auto max-w-full justify-start whitespace-normal px-0 py-1 text-left underline" />}>
        {label} <ArrowUpRight aria-hidden="true" />
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>Analyse du {formatTakeoffCompletionDate(date)}</SheetDescription>
        </SheetHeader>
        <div className="space-y-6 px-4 pb-6">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

function MethodDetails({ analysis, settings }: { analysis: TakeoffReading; settings: TakeoffAnalysisSettings }) {
  return (
    <>
      {analysis.order ? <p className="font-medium">{analysis.order}</p> : null}
      {settings.methods.length === 0 ? <p className="text-muted-foreground">Aucun réglage de lecture enregistré pour cette analyse.</p> : null}
      {settings.methods.map((method) => (
        <dl key={JSON.stringify(method)} className="grid grid-cols-2 gap-4 rounded-control border p-4">
          <Setting label="Niveau de lecture">{getBusinessLevelLabel(method.level)}</Setting>
          <Setting label="Objectif">{formatTakeoffObjectives(method.objectives ?? method.objective) || "Non renseigné"}</Setting>
          <Setting label="Base de mesure">{method.basis ? BASIS_LABELS[method.basis] : "Non renseignée"}</Setting>
          <Setting label="Unités">{method.unit ?? "Non renseignées"}</Setting>
        </dl>
      ))}
      <a className="journey-text-action [&>svg]:size-3.5" href="https://github.com/thannous/HEX_BC/blob/main/docs/metier/regles-metre.md"
        target="_blank" rel="noopener noreferrer">
        Consulter les règles du métré <ArrowUpRight aria-hidden="true" />
      </a>
    </>
  );
}

function ListDetails({ list, canManageTemplate }: { list: TakeoffAnalysisSettings["list"]; canManageTemplate: boolean }) {
  if (!list) return <p className="text-muted-foreground">Aucune révision de la liste des postes n’a été enregistrée pour cette analyse.</p>;
  const source = list.source;
  return (
    <>
      <dl className="grid grid-cols-2 gap-4 rounded-control border p-4">
        <Setting label={source.kind === "template" && source.scope ? "Dernier gabarit appliqué" : "Source"}>
          {source.kind === "template" ? source.title : source.kind === "dpgf" ? source.filename ?? "DPGF du dossier" : "Non renseignée"}
        </Setting>
        {source.kind === "template" ? <Setting label="Version utilisée">Version {source.version}</Setting> : null}
        <Setting label="Liste de l’affaire">Révision {list.revision}</Setting>
        <Setting label="Postes dans la liste">{list.itemCount}</Setting>
      </dl>
      {source.kind === "template" && source.families ? (
        <ul className="divide-y border-y" aria-label={source.scope ? "Postes de la liste par origine" : "Familles du gabarit utilisé"}>
          {source.families.map((family, index) => (
            <li key={index} className="py-2">
              <details>
                <summary className="cursor-pointer font-medium">{family.title} <span className="font-normal text-muted-foreground">· {family.lines.length}</span></summary>
                <ul className="mt-2 space-y-2 pl-4">
                  {family.lines.map((line, lineIndex) => (
                    <li key={lineIndex} className="flex justify-between gap-4"><span>{line.label}</span><span className="text-muted-foreground">{line.unit}</span></li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      ) : null}
      {source.kind === "template" && source.scope !== "personal" && canManageTemplate ? (
        <Link className="journey-text-action [&>svg]:size-3.5" href="/dashboard/admin/takeoff/item-template">
          Ouvrir le gabarit actuel en administration <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
    </>
  );
}

function ReviewAction({ projectId, analysis, exceptions = false, leads = true }: {
  projectId: string; analysis: TakeoffReading; exceptions?: boolean;
  /** The review is the page's next step, so its one ink button; outline when the page's next step is another. */
  leads?: boolean;
}) {
  const { reviews } = analysis;
  if (reviews.length === 0) return null;
  const label = exceptions ? "Voir tous les points" : "Ouvrir la revue";
  const variant = exceptions ? "link" : leads ? "primary" : "outline";
  const toReview = exceptions && analysis.readsList ? takeoffDpgfExceptionsHref : takeoffReviewHref;
  const href = (job: TakeoffReading["reviews"][number]) => toReview({ projectId, jobId: job.id, versionId: job.versionId });

  if (reviews.length === 1) {
    return (
      <Link href={href(reviews[0])} className={buttonVariants({ variant, size: "md" })}
        aria-label={exceptions ? undefined : "Ouvrir la revue de cette lecture"}>
        {label} <ArrowRight aria-hidden="true" />
      </Link>
    );
  }
  return (
    <Sheet>
      <SheetTrigger render={<Button variant={variant} />}>{label} <ArrowRight aria-hidden="true" /></SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{exceptions ? "Points à vérifier" : "Revue des quantités"}</SheetTitle>
          <SheetDescription>Lecture du {readingDate.format(new Date(analysis.createdAt))}</SheetDescription>
        </SheetHeader>
        <ul className="space-y-2 px-4 pb-6">
          {reviews.map((job) => (
            <li key={job.id}>
              <Link className="journey-text-action wrap-anywhere" href={href(job)}>
                {job.label} <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}

/** Local navigation remembers the last proven target, without inferring completion from a visit. */
function watchPlanReviewProgress(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener("pageshow", onChange);
  window.addEventListener("focus", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener("pageshow", onChange);
    window.removeEventListener("focus", onChange);
  };
}

function PlanReviewNavigation({ projectId, viewerKey, analysis, settings, query, leads }: {
  projectId: string; viewerKey: string; analysis: TakeoffReading; settings?: TakeoffAnalysisSettings;
  query: string; leads: boolean;
}) {
  const selectionKey = takeoffAnalysisSelectionKey(analysis);
  const bookmark = useSyncExternalStore(watchPlanReviewProgress, () => {
    const saved = readPlanReviewProgress(viewerKey, projectId, selectionKey);
    return saved ? `${saved.jobId}/${saved.itemId}` : "";
  }, () => "");
  const [bookmarkedJob, bookmarkedItem] = bookmark.split("/");
  const counts = new Map(settings?.planReviews?.map((row) => [row.jobId, row.toDecide]));
  const needsReview = analysis.reviews.filter((job) => !job.sent);
  const pending = needsReview.map((job) => counts.get(job.id));
  const toDecide = pending.reduce<number>((total, count) => total + (count ?? 0), 0);
  const progress = analysis.progress;
  const reviewsVisible = progress?.read === analysis.reviews.length;
  const complete = reviewsVisible && pending.every((count) => count != null);
  const resume = analysis.reviews.find((job) => job.id === bookmarkedJob);
  const next = resume ?? needsReview.find((job) => (counts.get(job.id) ?? 0) > 0) ?? needsReview[0] ?? analysis.reviews[0];
  const { data: resumedItem, error: resumeError } = useSWR(resume && bookmarkedItem
    ? ["takeoff-resumed-item", viewerKey, projectId, resume.id, bookmarkedItem] as const : null,
    ([, , project, , item]) => fetchItemLine(project, item), { shouldRetryOnError: false, revalidateOnFocus: true });
  // The bookmark was issued by the review of this job. Both current and historical reviews use the current list label.
  const resumedLabel = !resumeError && resumedItem && resumedItem.line.itemId === bookmarkedItem
    ? resumedItem.line.label : null;
  const button = useRef<HTMLAnchorElement>(null);
  const returnedPlan = new URLSearchParams(query).get(PLAN_REVIEW_RETURN_JOB);
  useEffect(() => {
    if (!returnedPlan || returnedPlan !== next?.id) return;
    let frame: number | undefined;
    const initial = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active === document.body || active?.matches("#dashboard-main-content, #metre")) button.current?.focus();
      });
    });
    return () => {
      window.cancelAnimationFrame(initial);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [returnedPlan, next?.id]);

  const href = (job: TakeoffReading["reviews"][number], itemId?: string) => planReviewHref({
    projectId, jobId: job.id, versionId: job.versionId, selectionKey, returnQuery: query, itemId,
  });
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-3 gap-4">
        <div><dt className="text-xs text-muted-foreground">Plans lus</dt>
          <dd className="font-mono text-lg font-semibold">{progress ? `${progress.read} / ${progress.total}` : "—"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Postes à décider</dt>
          <dd className="font-mono text-lg font-semibold">{complete ? COUNT_FORMAT.format(toDecide) : "—"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Plans envoyés au devis</dt>
          <dd className="font-mono text-lg font-semibold">{reviewsVisible ? COUNT_FORMAT.format(analysis.reviews.filter((job) => job.sent).length) : "—"}</dd></div>
      </dl>
      {next ? <div className="flex flex-wrap items-center gap-2">
        <Link ref={button} href={href(next, resume ? bookmarkedItem : undefined)} prefetch={false}
          className={cn(buttonVariants({ variant: leads ? "primary" : "outline", size: "md" }), "h-auto min-h-9 min-w-0 max-w-full text-left whitespace-normal py-2")}>
          <span className="min-w-0 space-y-1">
            <span className="block">{resume ? "Reprendre la revue" : needsReview.length ? "Commencer la revue" : "Consulter la revue"}</span>
            <span className="block wrap-anywhere text-xs font-normal"><strong className="font-medium">{next.label}</strong>{resumedLabel ? ` · ${resumedLabel}` : null}</span>
          </span>
          <ArrowRight aria-hidden="true" />
        </Link>
        {analysis.reviews.length > 1 ? <TakeoffPlanReviewChooser
          reviews={analysis.reviews} preferred={next} counts={counts}
          date={readingDate.format(new Date(analysis.createdAt))}
          href={(job) => href(job, bookmarkedJob === job.id ? bookmarkedItem : undefined)}
        /> : null}
      </div> : null}
    </div>
  );
}

/** The tone of an analysis as the sign before its state: done, still to look at, failed; a neutral state has none. */
const TONE_SIGNS: Record<TakeoffReading["tone"], StateSignKind | null> = {
  success: "validated", info: "proposed", warning: "proposed", danger: "blocking", neutral: null,
};

function Count({ value, one, many }: { value: number; one: string; many: string }) {
  // The figure in mono, its word in the sentence: the status still reads « 0 mesuré · 12 à vérifier ».
  return <><span className="font-mono">{COUNT_FORMAT.format(value)}</span> {value > 1 ? many : one}</>;
}

function ReviewProgress({ analysis, review }: { analysis: TakeoffReading; review: TakeoffAnalysisReview | null }) {
  const total = review ? review.measured + review.pending + review.notMeasured : 0;
  if (review && total > 0) {
    return (
      <div className="takeoff-reading-figure">
        <KeyFigure label="Postes mesurés" size="synthese"
          value={`${COUNT_FORMAT.format(review.measured)} / ${COUNT_FORMAT.format(total)}`} />
        {/* The bar repeats the sentence below in colour; the progress element keeps the measured share for assistive tech. */}
        <div aria-hidden="true">
          <StackedBar label="Répartition des postes" segments={[
            { value: review.measured, tone: "success", label: "mesurés" },
            { value: review.pending, tone: "warning", label: "à vérifier" },
            { value: review.notMeasured, tone: "soft", label: "non mesurés" },
          ]} />
        </div>
        <progress className="sr-only" aria-label="Postes mesurés" value={review.measured} max={total} />
        <p className="takeoff-reading-legend" role="status">
          <Count value={review.measured} one="mesuré" many="mesurés" /> · <span className="font-mono">{COUNT_FORMAT.format(review.pending)}</span> à vérifier · <Count value={review.notMeasured} one="non mesuré" many="non mesurés" />
          {analysis.plans.length > 1 ? <span className="block">Les lectures sont comptées par plan.</span> : null}
          {analysis.tone === "info" && analysis.coverage ? <span className="block">{analysis.coverage}</span> : null}
        </p>
      </div>
    );
  }
  return (
    <div className="takeoff-reading-figure">
      {analysis.progress ? (
        <>
          <KeyFigure label="Plans lus" size="synthese"
            value={`${COUNT_FORMAT.format(analysis.progress.read)} / ${COUNT_FORMAT.format(analysis.progress.total)}`} />
          <progress aria-label="Plans lus" value={analysis.progress.read} max={analysis.progress.total}
            className="takeoff-reading-progress" />
        </>
      ) : null}
      <p className="takeoff-reading-legend" role="status">{analysis.coverage ?? "Aucun résultat disponible"}</p>
    </div>
  );
}

function ReviewPoints({ projectId, analysis, query, review, pending, unavailable, busy }: {
  projectId: string; analysis: TakeoffReading; query: string; review: TakeoffAnalysisReview | null; pending: boolean; unavailable: boolean;
  busy: boolean;
}) {
  const params = new URLSearchParams(query);
  const pointToRestore = params.get(TAKEOFF_ANALYSIS_PARAM) === takeoffAnalysisSelectionKey(analysis)
    ? params.get(TAKEOFF_ANALYSIS_POINT_PARAM) : null;
  const linkToRestore = useRef<HTMLAnchorElement>(null);
  const restoredPoint = useRef<string | null>(null);
  useEffect(() => {
    const link = linkToRestore.current;
    if (!link || restoredPoint.current === pointToRestore) return;
    let returnFrame: number | undefined;
    const navigationFrame = window.requestAnimationFrame(() => {
      // The dashboard first focuses its main landmark on a change of route.
      returnFrame = window.requestAnimationFrame(() => {
        if (!link.isConnected) return;
        const active = document.activeElement;
        if (active === document.body || active?.id === "dashboard-main-content") link.focus();
        restoredPoint.current = pointToRestore;
      });
    });
    return () => {
      window.cancelAnimationFrame(navigationFrame);
      if (returnFrame !== undefined) window.cancelAnimationFrame(returnFrame);
    };
  }, [pointToRestore, review]);

  return (
    <section className="takeoff-overview-card takeoff-review-points" aria-labelledby="takeoff-review-points-heading"
      data-pending={pending ? "" : undefined} aria-busy={pending || busy || undefined}>
      <header className="takeoff-overview-card-heading">
        <h2 id="takeoff-review-points-heading" tabIndex={-1} className={`scroll-mt-24 ${FOCUS_TARGET}`}>Postes à vérifier</h2>
        {review ? <Badge variant={review.pending > 0 ? "warning" : "neutral"}>
          {analysis.planReview && !analysis.hand ? <><span>Signalements IA</span><span className="font-mono">{COUNT_FORMAT.format(review.pending)}</span></>
            : analysis.hand ? `${COUNT_FORMAT.format(review.pending)} ${HAND_ANALYSIS_ITEM_STATE.toLocaleLowerCase("fr")}`
            : `${review.pending} point${review.pending === 1 ? "" : "s"} à traiter`}
        </Badge> : null}
      </header>
      <div className="takeoff-card-body" inert={busy}>
      {review && review.points.length > 0 ? (
        <div className="table-scroll">
          <table className="register-table" data-register="synthese" aria-labelledby="takeoff-review-points-heading">
            <thead>
              <tr><th scope="col" data-sticky="start">Poste</th>{analysis.readsList ? <th scope="col">Plan</th> : <th scope="col" data-figure>Quantité</th>}<th scope="col">Point à vérifier</th></tr>
            </thead>
            <tbody>
              {review.points.map((point) => (
                <tr key={point.id}>
                  <th scope="row" data-sticky="start">
                    <Link href={atelierAnalysisPointHref(projectId, analysis, point.id, query)} prefetch={false}
                      ref={pointToRestore === point.id ? linkToRestore : undefined}
                      onNavigate={() => window.history.replaceState(null, "", `?${analysisPointReturnQuery(analysis, point.id, query)}`)}
                      className="text-primary underline underline-offset-2">{point.label}</Link>
                  </th>
                  {analysis.readsList ? <td className="wrap-anywhere">{point.planName ?? (analysis.planReview
                    ? analysis.reviews.find((job) => job.id === point.target.jobId)?.label : null) ?? "—"}</td>
                    : <td data-figure>{point.quantity === null ? "—" : [QUANTITY_FORMAT.format(point.quantity), point.unit].filter(Boolean).join(" ")}</td>}
                  <td>
                    <span className="inline-flex items-center gap-2 text-warning">
                      <StateSign kind="proposed" />{point.reason}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="takeoff-overview-note">
        {pending ? "Chargement des postes…" : unavailable ? "Les postes sont momentanément indisponibles."
          : review ? "Aucun point à vérifier pour cette lecture." : "Aucun résultat à vérifier pour cette lecture."}
      </p>}
      <div className="takeoff-overview-card-foot empty:hidden">
        <ReviewAction projectId={projectId} analysis={analysis} exceptions />
      </div>
      </div>
    </section>
  );
}

/**
 * The settings of one analysis, read once: the reading card and its points share the request. None without a reading.
 * Each answer is stamped with its analysis: the one kept while the next is read (`keepPreviousData`) serves a new revision
 * of the same analysis, never another analysis picked in the history, whose card would say the previous one's facts.
 */
function useAnalysisSettings(projectId: string, viewerKey: string, analysis: TakeoffReading | undefined) {
  const { data, error, mutate } = useSWR(analysis
    ? ["takeoff-analysis-settings", viewerKey, projectId, analysis.kind, analysis.id, analysis.settingsRevision] as const : null,
    async ([, , project, kind, id]) => ({ of: `${kind}:${id}`, settings: await callTakeoffApi(
      `/api/takeoff/activity-center/analysis-settings?${new URLSearchParams({ project_id: project, kind, id })}`,
      { method: "GET" }, takeoffAnalysisSettingsSchema, "Impossible de lire les réglages de cette analyse.", TAKEOFF_READ_REQUEST_TIMEOUT_MS,
    ) }),
    { shouldRetryOnError: false, keepPreviousData: true, revalidateOnFocus: true },
  );
  const own = analysis && data?.of === `${analysis.kind}:${analysis.id}` ? data.settings : undefined;
  return { settings: isTakeoffReadRefusal(error) ? undefined : own, error, mutate };
}

/** A heading the page gives the keyboard to after a change of view: it says where the focus is, however it got there. */
export const FOCUS_TARGET = "rounded-control focus:outline-2 focus:outline-offset-2 focus:outline-ring";

/**
 * The reading card: its frame and heading stay mounted from the first paint to every reading shown (the keyboard sent to
 * the heading stays there when the reading answers); what it says of a reading is mounted per reading. Before any
 * reading, it holds the room of one; while the page awaits the next view, it keeps the reading it shows, marked busy,
 * its controls inert.
 */
function readingTitle(analysis: TakeoffReading | undefined) {
  return analysis ? `${analysis.hand ? `${HAND_ANALYSIS_NAME} du` : "Lecture du"} ${readingDate.format(new Date(analysis.createdAt))}` : "Lecture";
}

function ReadingCard({ projectId, viewerKey, analysis, selection, canManageTemplate, reviewLeads, query, compact, busy, onChanged,
  onRequestChanged }: {
  projectId: string; viewerKey: string; analysis: TakeoffReading | undefined; selection: string | undefined;
  canManageTemplate: boolean; reviewLeads: boolean; query: string; compact: boolean; busy: boolean; onChanged?: () => void;
  onRequestChanged?: () => void;
}) {
  const { settings, error, mutate } = useAnalysisSettings(projectId, viewerKey, analysis);
  const pending = !analysis || (!settings && !error);
  const title = readingTitle(analysis);
  return (
    <section className="takeoff-overview-card takeoff-reading-card" aria-labelledby="takeoff-selected-heading"
      data-pending={pending ? "" : undefined} aria-busy={pending || busy || undefined}>
      <header className="takeoff-overview-card-heading">
        {/* While the page awaits the view the member asked for, the heading the keyboard is sent to says that it is
            being read, never the kept reading's title as the destination. */}
        <h2 id="takeoff-selected-heading" tabIndex={-1} className={FOCUS_TARGET}
          aria-label={busy ? "Chargement de la lecture…" : undefined}>
          {title}
        </h2>
        {analysis ? <Badge variant={analysis.tone}>{compact && analysis.planReview && analysis.tone === "success" && !analysis.hand ? "Lecture IA terminée" : analysis.status}</Badge> : null}
      </header>
      {analysis ? (
        <div key={selection} className="takeoff-card-body" inert={busy}>
          <SelectedReading projectId={projectId} viewerKey={viewerKey} analysis={analysis} canManageTemplate={canManageTemplate}
            query={query} pilotage={compact && Boolean(analysis.planReview)} reviewLeads={reviewLeads && !busy}
            settings={settings} error={error} reread={() => void mutate()} onChanged={onChanged} onRequestChanged={onRequestChanged} />
        </div>
      ) : <p className="takeoff-overview-note">Chargement de la lecture…</p>}
    </section>
  );
}

/** The rows of a reading launched but not started, each with the step of the preparation that holds its value. */
const PREPARED_ROWS: ReadonlyArray<{ key: Exclude<keyof TakeoffAnalysisPreparation, "waiting">; term: string;
  step: TakeoffPreparationStep; action: string }> = [
  { key: "plans", term: "Plans retenus", step: "plans", action: "Choisir les plans" },
  { key: "measures", term: "Mesures", step: "quantities", action: "Choisir les mesures" },
  { key: "method", term: "Méthode", step: "quantities", action: "Choisir la méthode" },
  { key: "scope", term: "Périmètre", step: "quantities", action: "Préciser le périmètre" },
  { key: "items", term: "Postes", step: "postes", action: "Choisir les postes" },
  { key: "points", term: "Points", step: "questions", action: "Répondre aux points" },
];

/** What the preparation of a reading not started says: a value missing leads to the step of the preparation that holds it. */
function preparedFacts(projectId: string, prepared: TakeoffAnalysisPreparation) {
  // A row the reading has no use for is absent (no list read by a free extraction), never « À choisir ».
  return PREPARED_ROWS.filter(({ key }) => prepared[key] !== undefined).map(({ key, term, step, action }) => {
    const value = prepared[key];
    return { term, mono: false, value: value ?? (
      <>
        <span className="block">À choisir</span>
        <Link className="journey-text-action pointer-coarse:min-h-11 [&>svg]:size-3.5" href={takeoffPreparationStepHref(projectId, step)}
          prefetch={false}>
          {action} <ArrowRight aria-hidden="true" />
        </Link>
      </>
    ) };
  });
}

/**
 * A reading that has not started: why it waits and, where the page shows the request through this card alone, the gesture
 * that starts it (« Reprendre », « Prendre en charge »), so that the member does not have to look for it in the estimate.
 * Beside a gesture that reads « avec ma clé API », the reason names no plan to resume with.
 */
function WaitingReading({ projectId, analysis, waiting, onRequestChanged, cancel }: {
  projectId: string; analysis: TakeoffReading; waiting: string | null; onRequestChanged?: () => void;
  /** « Annuler ce lancement », for a member who may cancel it. */
  cancel?: ReactNode;
}) {
  const [viaKey, setViaKey] = useState(false);
  const held = onRequestChanged ? analysis.held : undefined;
  const action = held?.action;
  const assumes = action && (action.kind === "take_on" || action.kind === "resume") && action.label ? { kind: action.kind, label: action.label } : null;
  // The request's own reason first, read with its gesture: the settings' sentence may still be the one of before a gesture.
  const reason = (assumes && viaKey ? describeTakeoffLaunchReasonWithKey(held?.reason?.code) : null) ?? held?.reason?.message ?? waiting;
  return (
    <div className="takeoff-reading-figure">
      <p className="takeoff-reading-legend" role="status">{reason ?? "La lecture n’a pas encore démarré."}</p>
      {action && assumes && onRequestChanged ? (
        <TakeoffAssumeControls key={`${analysis.id}:${action.mandateRevision}`} projectId={projectId} requestId={analysis.id}
          revision={action.mandateRevision} action={assumes.kind} label={assumes.label} busyLabel="Enregistrement…"
          className="pointer-coarse:min-h-11" onChanged={onRequestChanged} onSource={setViaKey} />
      ) : action?.kind === "open_mac" ? (
        <p className="takeoff-reading-legend">Ouvrez MergeOne sur le Mac connecté pour reprendre ce métré avec votre forfait.</p>
      ) : null}
      {cancel}
    </div>
  );
}

function SelectedReading({ projectId, viewerKey, analysis, canManageTemplate, reviewLeads, settings, query, pilotage, error, reread,
  onChanged, onRequestChanged }: {
  projectId: string; viewerKey: string; analysis: TakeoffReading; canManageTemplate: boolean; reviewLeads: boolean;
  query: string; pilotage: boolean;
  settings: TakeoffAnalysisSettings | undefined; error: unknown; reread: () => void;
  /** After a gesture on the reading (its launch canceled): the page reads the affaire's takeoff again. */
  onChanged?: () => void;
  onRequestChanged?: () => void;
}) {
  const prepared = settings?.preparation;
  const source = settings?.list?.source;
  const listSummary = source?.kind === "template" ? `${source.title} v${source.version}`
    : source?.kind === "dpgf" ? "DPGF du dossier" : null;
  const bases = [...new Set(settings?.methods.flatMap(({ basis }) => basis ? [BASIS_LABELS[basis]] : []) ?? [])];
  const methodSummary = [analysis.order, ...bases].filter(Boolean).join(" · ");
  const plans = analysis.plans.length;
  const engine = settings?.engines.join(" · ") || settings?.models.join(" · ");

  return (
    <>
      {pilotage ? <PlanReviewNavigation projectId={projectId} viewerKey={viewerKey} analysis={analysis} settings={settings}
        query={query} leads={reviewLeads} /> : prepared || (onRequestChanged && analysis.held) ? (
        // Not started: why it waits, where the reading's progress will be, and its cancel for a member who may. A request
        // held for a member says so with its gesture whether or not its preparation was read.
        <WaitingReading projectId={projectId} analysis={analysis} waiting={prepared?.waiting ?? null} onRequestChanged={onRequestChanged}
          cancel={prepared?.canCancel && analysis.kind === "request" ? <TakeoffLaunchCancelControl projectId={projectId}
            requestId={analysis.id} className="justify-self-start" onCanceled={() => { reread(); onChanged?.(); }} /> : null} />
      ) : <ReviewProgress analysis={analysis} review={settings?.review ?? null} />}
      <DefinitionList className="takeoff-reading-facts" items={prepared ? preparedFacts(projectId, prepared) : [
        // The two facts that gain a link once read hold that line's height before it: the card does not move.
        { term: "Méthode", mono: false, value: (
          <span className="block min-h-7">
            {methodSummary || (settings ? "Non renseignée" : "—")}
            {settings ? (
              <Details label="Voir la méthode du métré" title="Méthode du métré" date={analysis.createdAt}>
                <MethodDetails analysis={analysis} settings={settings} />
              </Details>
            ) : null}
          </span>
        ) },
        { term: "Gabarit", mono: false, value: (
          <span className="block min-h-7">
            {listSummary ? `${listSummary} · liste rév. ${settings?.list?.revision}` : settings ? "Aucun gabarit renseigné" : "—"}
            {settings ? (
              <Details label={source?.kind === "dpgf" ? "Voir la source des postes" : "Voir le gabarit utilisé"}
                title={source?.kind === "dpgf" ? "Source des postes" : "Gabarit utilisé"} date={analysis.createdAt}>
                <ListDetails list={settings.list} canManageTemplate={canManageTemplate} />
              </Details>
            ) : null}
          </span>
        ) },
        plans > 0 ? { term: "Plans retenus", value: `${plans} plan${plans === 1 ? "" : "s"}` }
          : { term: "Plans retenus", mono: false, value: analysis.sourceName ?? "Périmètre non renseigné" },
        ...(engine ? [{ term: "Moteur IA", value: engine }] : []),
      ]} />
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" role="status">
          <p className="text-muted-foreground">Réglages momentanément indisponibles.</p>
          <Button size="sm" variant="outline" onClick={reread}>Relire les réglages</Button>
        </div>
      ) : !settings ? <p role="status" className="takeoff-overview-note">Chargement des réglages…</p> : null}
      {pilotage ? <details className="w-full text-sm">
        <summary className="w-fit cursor-pointer font-medium">{analysis.hand ? "Postes de la mesure à la main" : "Résultats de la lecture IA"}</summary>
        <div className="space-y-2 pt-4">
          <ReviewProgress analysis={analysis} review={settings?.review ?? null} />
          {settings?.review && settings.review.pending > 0 ? (
            <a href="#takeoff-review-points-heading" className="journey-text-action [&>svg]:size-3.5">
              Voir les signalements <ArrowRight aria-hidden="true" />
            </a>
          ) : null}
        </div>
      </details> : <ReviewAction projectId={projectId} analysis={analysis} leads={reviewLeads} />}
    </>
  );
}

function SelectedPoints({ projectId, viewerKey, analysis, query, busy }: {
  projectId: string; viewerKey: string; analysis: TakeoffReading; query: string; busy: boolean;
}) {
  const { settings, error } = useAnalysisSettings(projectId, viewerKey, analysis);
  return <ReviewPoints projectId={projectId} analysis={analysis} query={query} review={settings?.review ?? null}
    pending={!settings && !error} unavailable={Boolean(error || settings?.reviewUnavailable)} busy={busy} />;
}

function historyName(analysis: TakeoffReading) {
  return analysis.plans.length > 0 ? analysis.plans.map(({ name }) => name).join(" + ") : analysis.sourceName ?? "";
}

export function TakeoffAnalysisOverview({ projectId, viewerKey, current, history, standaloneJobs,
  canManageTemplate, pageControls, loading, paginatedHistory, emptyAction, saysEmpty = true, reviewLeads = true, compact = false, busy = false,
  onChanged, onRequestChanged }: {
  projectId: string;
  viewerKey: string;
  current: TakeoffRequestActivity | null;
  history: TakeoffRequestActivity[];
  standaloneJobs: StandaloneJob[];
  canManageTemplate: boolean;
  pageControls: ReactNode;
  loading: boolean;
  paginatedHistory: boolean;
  emptyAction?: ReactNode;
  /** Whether the reads answered that there is no analysis: a failed read says nothing of the kind. */
  saysEmpty?: boolean;
  /** Whether « Ouvrir la revue » is the page's next step (its one ink button); the page says so, by default it is. */
  reviewLeads?: boolean;
  compact?: boolean;
  /**
   * What is shown is the previous view's answer while the page awaits the next one: kept in place, marked busy, its
   * controls inert, never the step.
   */
  busy?: boolean;
  /** After a gesture on the reading shown (its launch canceled): the page reads the affaire's takeoff again. */
  onChanged?: () => void;
  /**
   * Given where the reading card is all the page shows of a request: the card then offers the gesture of a request that
   * waits for a member, and tells the page when it was made. Absent where a request panel holds that gesture.
   */
  onRequestChanged?: () => void;
}) {
  const query = useSearchParams()?.toString() ?? "";
  const selectedKey = new URLSearchParams(query).get(TAKEOFF_ANALYSIS_PARAM);
  const analyses = takeoffReadings({ current, history, standaloneJobs });
  const selected = shownTakeoffReading(analyses, selectedKey);
  const selection = selected ? takeoffAnalysisSelectionKey(selected) : undefined;
  const proofQuery = new URLSearchParams(query);
  if (compact) proofQuery.set("view", "takeoff");
  // A return from a paginated history can reopen the exact analysis through its existing linked view.
  if (selected && paginatedHistory) proofQuery.set(selected.kind, selected.id);
  // The reading that replaces a kept one is announced once, politely, when it arrives: the reading card's heading changes
  // in place, which a screen reader would not say.
  const title = readingTitle(selected);
  const [arrival, setArrival] = useState({ busy, from: title, said: "" });
  if (arrival.busy !== busy) {
    setArrival({ busy, from: busy ? title : arrival.from, said: !busy && title !== arrival.from ? `${title} affichée.` : "" });
  }
  const select = (analysis: TakeoffReading) => {
    const next = new URLSearchParams(query);
    next.set(TAKEOFF_ANALYSIS_PARAM, takeoffAnalysisSelectionKey(analysis));
    next.delete(TAKEOFF_ANALYSIS_POINT_PARAM);
    window.history.replaceState(null, "", `?${next}`);
  };

  return (
    <div className="takeoff-analysis-overview" aria-busy={busy || undefined}>
      <p className="sr-only" role="status">{arrival.said}</p>
      {/* The reading is the work; the history only picks which reading, so it stays beside it, narrower. */}
      <div className="takeoff-overview-band">
        {selected || loading ? <ReadingCard projectId={projectId} viewerKey={viewerKey} analysis={selected} selection={selection}
          canManageTemplate={canManageTemplate} reviewLeads={reviewLeads} query={proofQuery.toString()} compact={compact} busy={busy}
          onChanged={onChanged} onRequestChanged={onRequestChanged} /> : null}
        <section className="takeoff-overview-card takeoff-overview-history" aria-labelledby="takeoff-overview-history"
          data-pending={loading && analyses.length === 0 ? "" : undefined} aria-busy={(loading && analyses.length === 0) || busy || undefined}>
          <header className="takeoff-overview-card-heading"><h2 id="takeoff-overview-history">Historique</h2></header>
          {analyses.length > 0 ? (
            <>
              <ul className="takeoff-history-list" inert={busy}>
                {analyses.map((analysis) => {
                  const sign = TONE_SIGNS[analysis.tone];
                  const name = historyName(analysis);
                  const plans = analysis.plans.length;
                  return (
                    <li key={takeoffAnalysisSelectionKey(analysis)}>
                      <Button variant="ghost" aria-pressed={analysis === selected} className="takeoff-history-entry"
                        onClick={() => select(analysis)}>
                        <time className="font-mono" dateTime={analysis.createdAt}>{historyDate.format(new Date(analysis.createdAt))}</time>
                        {/* The names may be cut; how many plans the reading read never is. */}
                        <span className="takeoff-history-name flex">
                          {name ? <OneLine>{name}</OneLine> : null}
                          {plans > 0 ? <span className="shrink-0 whitespace-pre text-muted-foreground">{` · ${plans} plan${plans > 1 ? "s" : ""}`}</span> : null}
                        </span>
                        <span className="takeoff-history-state">
                          {sign ? <StateSign kind={sign} /> : null}{analysis.status}
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <p className="takeoff-overview-note">Les réglages affichés correspondent à l’analyse sélectionnée.</p>
            </>
          ) : (
            <>
              {loading || saysEmpty ? (
                <p className="takeoff-overview-note">{loading ? "Chargement de l’historique…" : "Aucune analyse enregistrée."}</p>
              ) : null}
              {loading ? null : emptyAction}
            </>
          )}
          {pageControls}
        </section>
      </div>
      {selected ? <SelectedPoints key={selection} projectId={projectId} viewerKey={viewerKey} analysis={selected}
        query={proofQuery.toString()} busy={busy} /> : loading ? (
        <section className="takeoff-overview-card takeoff-review-points" aria-labelledby="takeoff-review-points-heading" data-pending=""
          aria-busy="true">
          <header className="takeoff-overview-card-heading"><h2 id="takeoff-review-points-heading">Postes à vérifier</h2></header>
          <p className="takeoff-overview-note">Chargement des postes…</p>
        </section>
      ) : null}
    </div>
  );
}
