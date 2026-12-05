"use client";

import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import useSWR from "swr";

import { COUNT_FORMAT, QUANTITY_FORMAT } from "@/lib/format/fr";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { OneLine } from "@/components/ui/one-line";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { StackedBar } from "@/components/ui/stacked-bar";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { takeoffAnalysisSettingsSchema, type TakeoffAnalysisReview, type TakeoffAnalysisSettings } from "@/lib/takeoff/analysis-settings-contract";
import { analysisPointReturnQuery, atelierAnalysisPointHref, takeoffAnalysisSelectionKey,
  TAKEOFF_ANALYSIS_PARAM, TAKEOFF_ANALYSIS_POINT_PARAM } from "@/lib/takeoff/atelier-proof";
import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import { getBusinessLevelLabel } from "@/lib/takeoff/job-list-labels";
import { formatTakeoffObjectives } from "@/lib/takeoff/preparation";
import { describeTakeoffRequestActivityCoverage } from "@/lib/takeoff/request-activity";
import type { TakeoffHistoryJob, TakeoffRequestActivity } from "@/lib/takeoff/request-activity-contracts";
import { takeoffDpgfExceptionsHref, takeoffReviewHref } from "@/lib/takeoff/review-href";
import type { TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

import { isTakeoffReadRefusal } from "./useTakeoffRequestActivity";

import "./takeoff-analysis-overview.css";

type StandaloneJob = TakeoffHistoryJob & Partial<Pick<TakeoffActivityCenterResponse["jobs"][number], "plans" | "operatorStateLabel">>;
type Analysis = {
  id: string;
  kind: "request" | "job";
  createdAt: string;
  settingsRevision: string;
  status: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  order: string | null;
  sourceName?: string | null;
  readsList: boolean;
  plans: NonNullable<StandaloneJob["plans"]>;
  coverage: string | null;
  progress: { read: number; total: number } | null;
  reviews: { id: string; versionId: string | null; label: string }[];
};

const historyDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
const readingDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" });

const BASIS_LABELS = {
  dimensioned: "Cotes explicites",
  calibrated: "Échelle par calibration",
  documented: "Comptage ou quantités documentaires",
  documentary_evidence: "Cotes et preuves du dossier",
} as const;

function fromRequest(request: TakeoffRequestActivity, describeStatus: (request: TakeoffRequestActivity) => string): Analysis {
  const reviewing = new Map(request.jobs.map((job) => [job.jobId, job]));
  const units = request.units?.units ?? [];
  const plans = request.units?.format === "grouped" ? request.groupedPlans
    : units.map(({ name, pages }) => ({ name, pages }));
  const tone = request.state === "admitted" ? "info"
    : request.outcome === "success" ? "success"
    : request.outcome === "failure" ? "danger"
    : request.outcome === "partial" ? "warning" : "neutral";

  return {
    id: request.id, kind: "request", createdAt: request.createdAt, status: describeStatus(request), tone, plans,
    settingsRevision: [request.admittedAt, request.closedAt, ...request.jobs.map((job) => job.lastTransitionAt)].join("|"),
    readsList: request.order === "item_list",
    order: request.units ? (request.order === "item_list" ? "Lecture sur la liste des postes" : "Lecture libre") : null,
    coverage: describeTakeoffRequestActivityCoverage(request),
    progress: request.units?.format === "per_plan" && request.units.coverage.expected > 0
      ? { read: request.units.coverage.succeeded, total: request.units.coverage.expected } : null,
    reviews: units.flatMap((unit) => {
      const job = reviewing.get(unit.jobId);
      return unit.reviewable && job ? [{ id: job.jobId, versionId: job.estimateVersionId, label: unit.name }] : [];
    }),
  };
}

function fromJob(job: StandaloneJob): Analysis {
  const done = job.technicalStatusRaw === "completed" || job.technicalStatusRaw === "applied";
  const failed = job.technicalStatusRaw === "failed";
  return {
    id: job.jobId, kind: "job", createdAt: job.createdAt, status: job.operatorStateLabel ?? job.statusLabel,
    tone: done ? "success" : failed ? "danger" : "neutral",
    settingsRevision: [job.technicalStatusRaw, job.model].join("|"),
    sourceName: job.sourceFileName, order: null, readsList: false, plans: job.plans ?? [], coverage: null, progress: null,
    reviews: done ? [{ id: job.jobId, versionId: job.estimateVersionId, label: "Analyse" }] : [],
  };
}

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

function MethodDetails({ analysis, settings }: { analysis: Analysis; settings: TakeoffAnalysisSettings }) {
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
  projectId: string; analysis: Analysis; exceptions?: boolean;
  /** The review is the page's next step, so its one ink button; outline when the page's next step is another. */
  leads?: boolean;
}) {
  const { reviews } = analysis;
  if (reviews.length === 0) return null;
  const label = exceptions ? "Voir tous les points" : "Ouvrir la revue";
  const variant = exceptions ? "link" : leads ? "primary" : "outline";
  const toReview = exceptions && analysis.readsList ? takeoffDpgfExceptionsHref : takeoffReviewHref;
  const href = (job: Analysis["reviews"][number]) => toReview({ projectId, jobId: job.id, versionId: job.versionId });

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

/** The tone of an analysis as the sign before its state: done, still to look at, failed; a neutral state has none. */
const TONE_SIGNS: Record<Analysis["tone"], StateSignKind | null> = {
  success: "validated", info: "proposed", warning: "proposed", danger: "blocking", neutral: null,
};

function Count({ value, one, many }: { value: number; one: string; many: string }) {
  // The figure in mono, its word in the sentence: the status still reads « 0 mesuré · 12 à vérifier ».
  return <><span className="font-mono">{COUNT_FORMAT.format(value)}</span> {value > 1 ? many : one}</>;
}

function ReviewProgress({ analysis, review }: { analysis: Analysis; review: TakeoffAnalysisReview | null }) {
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

function ReviewPoints({ projectId, analysis, query, review, pending, unavailable }: {
  projectId: string; analysis: Analysis; query: string; review: TakeoffAnalysisReview | null; pending: boolean; unavailable: boolean;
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
    <section className="takeoff-overview-card takeoff-review-points" aria-labelledby="takeoff-review-points-heading">
      <header className="takeoff-overview-card-heading">
        <h2 id="takeoff-review-points-heading">Postes à vérifier</h2>
        {review ? <Badge variant={review.pending > 0 ? "warning" : "neutral"}>
          {review.pending} point{review.pending === 1 ? "" : "s"} à traiter
        </Badge> : null}
      </header>
      {review && review.points.length > 0 ? (
        <div className="table-scroll">
          <table className="register-table" data-register="synthese" aria-labelledby="takeoff-review-points-heading">
            <thead>
              <tr><th scope="col" data-sticky="start">Poste</th><th scope="col" data-figure>Quantité</th><th scope="col">Point à vérifier</th></tr>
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
                  <td data-figure>{point.quantity === null ? "—" : [QUANTITY_FORMAT.format(point.quantity), point.unit].filter(Boolean).join(" ")}</td>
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
    </section>
  );
}

/** The settings of one analysis, read once: the reading card and its points share the request. */
function useAnalysisSettings(projectId: string, viewerKey: string, analysis: Analysis) {
  const { data, error, mutate } = useSWR(
    ["takeoff-analysis-settings", viewerKey, projectId, analysis.kind, analysis.id, analysis.settingsRevision] as const,
    ([, , project, kind, id]) => callTakeoffApi(
      `/api/takeoff/activity-center/analysis-settings?${new URLSearchParams({ project_id: project, kind, id })}`,
      { method: "GET" }, takeoffAnalysisSettingsSchema, "Impossible de lire les réglages de cette analyse.", TAKEOFF_READ_REQUEST_TIMEOUT_MS,
    ),
    { shouldRetryOnError: false, keepPreviousData: true },
  );
  return { settings: isTakeoffReadRefusal(error) ? undefined : data, error, mutate };
}

function SelectedReading({ projectId, viewerKey, analysis, canManageTemplate, reviewLeads }: {
  projectId: string; viewerKey: string; analysis: Analysis; canManageTemplate: boolean; reviewLeads: boolean;
}) {
  const { settings, error, mutate } = useAnalysisSettings(projectId, viewerKey, analysis);
  const source = settings?.list?.source;
  const listSummary = source?.kind === "template" ? `${source.title} v${source.version}`
    : source?.kind === "dpgf" ? "DPGF du dossier" : null;
  const bases = [...new Set(settings?.methods.flatMap(({ basis }) => basis ? [BASIS_LABELS[basis]] : []) ?? [])];
  const methodSummary = [analysis.order, ...bases].filter(Boolean).join(" · ");
  const plans = analysis.plans.length;
  const engine = settings?.engines.join(" · ") || settings?.models.join(" · ");

  return (
    <section className="takeoff-overview-card takeoff-reading-card" aria-labelledby="takeoff-selected-heading">
      <header className="takeoff-overview-card-heading">
        <h2 id="takeoff-selected-heading">Lecture du {readingDate.format(new Date(analysis.createdAt))}</h2>
        <Badge variant={analysis.tone}>{analysis.status}</Badge>
      </header>
      <ReviewProgress analysis={analysis} review={settings?.review ?? null} />
      <DefinitionList className="takeoff-reading-facts" items={[
        { term: "Méthode", mono: false, value: (
          <>
            {methodSummary || (settings ? "Non renseignée" : "—")}
            {settings ? (
              <Details label="Voir la méthode du métré" title="Méthode du métré" date={analysis.createdAt}>
                <MethodDetails analysis={analysis} settings={settings} />
              </Details>
            ) : null}
          </>
        ) },
        { term: "Gabarit", mono: false, value: (
          <>
            {listSummary ? `${listSummary} · liste rév. ${settings?.list?.revision}` : settings ? "Aucun gabarit renseigné" : "—"}
            {settings ? (
              <Details label={source?.kind === "dpgf" ? "Voir la source des postes" : "Voir le gabarit utilisé"}
                title={source?.kind === "dpgf" ? "Source des postes" : "Gabarit utilisé"} date={analysis.createdAt}>
                <ListDetails list={settings.list} canManageTemplate={canManageTemplate} />
              </Details>
            ) : null}
          </>
        ) },
        plans > 0 ? { term: "Plans retenus", value: `${plans} plan${plans === 1 ? "" : "s"}` }
          : { term: "Plans retenus", mono: false, value: analysis.sourceName ?? "Périmètre non renseigné" },
        ...(engine ? [{ term: "Moteur IA", value: engine }] : []),
      ]} />
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" role="status">
          <p className="text-muted-foreground">Réglages momentanément indisponibles.</p>
          <Button size="sm" variant="outline" onClick={() => void mutate()}>Relire les réglages</Button>
        </div>
      ) : !settings ? <p role="status" className="takeoff-overview-note">Chargement des réglages…</p> : null}
      <ReviewAction projectId={projectId} analysis={analysis} leads={reviewLeads} />
    </section>
  );
}

function SelectedPoints({ projectId, viewerKey, analysis, query }: {
  projectId: string; viewerKey: string; analysis: Analysis; query: string;
}) {
  const { settings, error } = useAnalysisSettings(projectId, viewerKey, analysis);
  return <ReviewPoints projectId={projectId} analysis={analysis} query={query} review={settings?.review ?? null}
    pending={!settings && !error} unavailable={Boolean(error || settings?.reviewUnavailable)} />;
}

function historyName(analysis: Analysis) {
  return analysis.plans.length > 0 ? analysis.plans.map(({ name }) => name).join(" + ") : analysis.sourceName ?? "";
}

export function TakeoffAnalysisOverview({ projectId, viewerKey, current, history, standaloneJobs, describeStatus,
  canManageTemplate, pageControls, loading, paginatedHistory, emptyAction, reviewLeads = true }: {
  projectId: string;
  viewerKey: string;
  current: TakeoffRequestActivity | null;
  history: TakeoffRequestActivity[];
  standaloneJobs: StandaloneJob[];
  describeStatus: (request: TakeoffRequestActivity) => string;
  canManageTemplate: boolean;
  pageControls: ReactNode;
  loading: boolean;
  paginatedHistory: boolean;
  emptyAction?: ReactNode;
  /** Whether « Ouvrir la revue » is the page's next step (its one ink button); the page says so, by default it is. */
  reviewLeads?: boolean;
}) {
  const query = useSearchParams()?.toString() ?? "";
  const selectedKey = new URLSearchParams(query).get(TAKEOFF_ANALYSIS_PARAM);
  const analyses = [...(current ? [current] : []), ...history.filter((entry) => entry.id !== current?.id)]
    .map((entry) => fromRequest(entry, describeStatus)).concat(standaloneJobs.map(fromJob))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const selected = analyses.find((analysis) => takeoffAnalysisSelectionKey(analysis) === selectedKey) ?? analyses[0];
  const selection = selected ? takeoffAnalysisSelectionKey(selected) : undefined;
  const proofQuery = new URLSearchParams(query);
  // A return from a paginated history can reopen the exact analysis through its existing linked view.
  if (selected && paginatedHistory) proofQuery.set(selected.kind, selected.id);
  const select = (analysis: Analysis) => {
    const next = new URLSearchParams(query);
    next.set(TAKEOFF_ANALYSIS_PARAM, takeoffAnalysisSelectionKey(analysis));
    next.delete(TAKEOFF_ANALYSIS_POINT_PARAM);
    window.history.replaceState(null, "", `?${next}`);
  };

  return (
    <div className="takeoff-analysis-overview">
      {/* The reading is the work; the history only picks which reading, so it stays beside it, narrower. */}
      <div className="takeoff-overview-band">
        {selected ? <SelectedReading key={selection} projectId={projectId} viewerKey={viewerKey} analysis={selected}
          canManageTemplate={canManageTemplate} reviewLeads={reviewLeads} /> : null}
        <section className="takeoff-overview-card takeoff-overview-history" aria-labelledby="takeoff-overview-history">
          <header className="takeoff-overview-card-heading"><h2 id="takeoff-overview-history">Historique</h2></header>
          {analyses.length > 0 ? (
            <>
              <ul className="takeoff-history-list">
                {analyses.map((analysis) => {
                  const sign = TONE_SIGNS[analysis.tone];
                  const name = historyName(analysis);
                  return (
                    <li key={takeoffAnalysisSelectionKey(analysis)}>
                      <Button variant="ghost" aria-pressed={analysis === selected} className="takeoff-history-entry"
                        onClick={() => select(analysis)}>
                        <time className="font-mono" dateTime={analysis.createdAt}>{historyDate.format(new Date(analysis.createdAt))}</time>
                        {name ? <OneLine className="takeoff-history-name">{name}</OneLine> : <span className="takeoff-history-name" />}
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
              <p className="takeoff-overview-note">{loading ? "Chargement de l’historique…" : "Aucune analyse enregistrée."}</p>
              {loading ? null : emptyAction}
            </>
          )}
          {pageControls}
        </section>
      </div>
      {selected ? <SelectedPoints key={selection} projectId={projectId} viewerKey={viewerKey} analysis={selected}
        query={proofQuery.toString()} /> : null}
    </div>
  );
}
