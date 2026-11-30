"use client";

import { ArrowDown, ArrowRight, ArrowUpRight, FileText } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import useSWR from "swr";

import { JourneyPanel } from "@/components/journey/JourneyPage";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { TakeoffActivityCenterResponse } from "@/lib/takeoff/activity-center-contracts";
import { takeoffAnalysisSettingsSchema, type TakeoffAnalysisSettings } from "@/lib/takeoff/analysis-settings-contract";
import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import { getBusinessLevelLabel } from "@/lib/takeoff/job-list-labels";
import { TAKEOFF_PREPARATION_OBJECTIVES } from "@/lib/takeoff/preparation";
import { describeTakeoffRequestActivityCoverage, describeTakeoffRequestPages } from "@/lib/takeoff/request-activity";
import type { TakeoffRequestActivity } from "@/lib/takeoff/request-activity-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

import { isTakeoffReadRefusal } from "./useTakeoffRequestActivity";

type StandaloneJob = TakeoffActivityCenterResponse["jobs"][number];
type Analysis = {
  id: string;
  kind: "request" | "job";
  createdAt: string;
  settingsRevision: string;
  status: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  order: string | null;
  plans: NonNullable<StandaloneJob["plans"]>;
  coverage: string | null;
  progress: { read: number; total: number } | null;
  reviews: { id: string; versionId: string | null; label: string }[];
};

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
    settingsRevision: job.model ?? job.technicalStatusRaw,
    order: null, plans: job.plans ?? [], coverage: null, progress: null,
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
      <SheetTrigger render={<Button variant="link" size="sm" className="h-auto px-0 py-1 text-left" />}>
        {label} <ArrowUpRight aria-hidden="true" />
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>Analyse du {formatTakeoffCompletionDate(date)}</SheetDescription>
        </SheetHeader>
        <div className="space-y-5 px-4 pb-6">{children}</div>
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
        <dl key={JSON.stringify(method)} className="grid grid-cols-2 gap-4 rounded-lg border p-4">
          <Setting label="Niveau de lecture">{getBusinessLevelLabel(method.level)}</Setting>
          <Setting label="Objectif">{method.objective ? TAKEOFF_PREPARATION_OBJECTIVES[method.objective] : "Non renseigné"}</Setting>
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
      <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4">
        <Setting label="Source">
          {source.kind === "template" ? source.title : source.kind === "dpgf" ? source.filename ?? "DPGF du dossier" : "Non renseignée"}
        </Setting>
        {source.kind === "template" ? <Setting label="Version utilisée">Version {source.version}</Setting> : null}
        <Setting label="Liste de l’affaire">Révision {list.revision}</Setting>
        <Setting label="Postes dans la liste">{list.itemCount}</Setting>
      </dl>
      {source.kind === "template" && source.families ? (
        <ul className="divide-y border-y" aria-label="Familles du gabarit utilisé">
          {source.families.map((family, index) => (
            <li key={index} className="py-2">
              <details>
                <summary className="cursor-pointer font-medium">{family.title} <span className="font-normal text-muted-foreground">· {family.lines.length}</span></summary>
                <ul className="mt-2 space-y-2 pl-4">
                  {family.lines.map((line, lineIndex) => (
                    <li key={lineIndex} className="flex justify-between gap-3"><span>{line.label}</span><span className="text-muted-foreground">{line.unit}</span></li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      ) : null}
      {source.kind === "template" && canManageTemplate ? (
        <Link className="journey-text-action [&>svg]:size-3.5" href="/dashboard/admin/takeoff/item-template">
          Ouvrir le gabarit actuel en administration <ArrowRight aria-hidden="true" />
        </Link>
      ) : null}
    </>
  );
}

function SelectedAnalysis({ projectId, viewerKey, analysis, canManageTemplate }: {
  projectId: string; viewerKey: string; analysis: Analysis; canManageTemplate: boolean;
}) {
  const { data, error, mutate } = useSWR(
    ["takeoff-analysis-settings", viewerKey, projectId, analysis.kind, analysis.id, analysis.settingsRevision] as const,
    ([, , project, kind, id]) => callTakeoffApi(
      `/api/takeoff/activity-center/analysis-settings?${new URLSearchParams({ project_id: project, kind, id })}`,
      { method: "GET" }, takeoffAnalysisSettingsSchema, "Impossible de lire les réglages de cette analyse.", TAKEOFF_READ_REQUEST_TIMEOUT_MS,
    ),
    { shouldRetryOnError: false, keepPreviousData: true },
  );
  const settings = isTakeoffReadRefusal(error) ? undefined : data;
  const source = settings?.list?.source;
  const listSummary = (source?.kind === "template" ? `${source.title} v${source.version}`
    : source?.kind === "dpgf" ? "DPGF du dossier" : null);
  const bases = [...new Set(settings?.methods.flatMap(({ basis }) => basis ? [BASIS_LABELS[basis]] : []) ?? [])];
  const methodSummary = [analysis.order, ...bases].filter(Boolean).join(" · ");
  const { reviews } = analysis;
  const reviewLink = (job: Analysis["reviews"][number], label: string) => (
    <Link key={job.id} className={buttonVariants({ variant: "primary", size: "sm" })}
      href={takeoffReviewHref({ projectId, jobId: job.id, versionId: job.versionId })}>
      <span className="truncate">{label}</span> <ArrowRight aria-hidden="true" />
    </Link>
  );

  return (
    <JourneyPanel headingId="takeoff-selected-heading" title={`Analyse du ${formatTakeoffCompletionDate(analysis.createdAt)}`}
      actions={<Badge variant={analysis.tone}>{analysis.status}</Badge>}>
      <div className="journey-panel-body space-y-4">
        {analysis.progress && (
          <progress aria-label="Plans lus" value={analysis.progress.read} max={analysis.progress.total}
            className="block h-2 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-success [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-success" />
        )}
        {analysis.coverage ? <p className="text-sm text-muted-foreground" role="status">{analysis.coverage}</p> : null}
        <dl className="grid gap-x-5 gap-y-4 rounded-lg border bg-muted/30 p-4 sm:grid-cols-2">
          <Setting label="Méthode">
            <p>{methodSummary || (settings ? "Non renseignée" : "—")}</p>
            {settings ? (
              <Details label="Voir la méthode du métré" title="Méthode du métré" date={analysis.createdAt}>
                <MethodDetails analysis={analysis} settings={settings} />
              </Details>
            ) : null}
          </Setting>
          <Setting label="Gabarit">
            <p>{listSummary ? `${listSummary} · liste rév. ${settings?.list?.revision}` : settings ? "Aucun gabarit renseigné" : "—"}</p>
            {settings ? (
              <Details label={source?.kind === "dpgf" ? "Voir la source des postes" : "Voir le gabarit utilisé"}
                title={source?.kind === "dpgf" ? "Source des postes" : "Gabarit utilisé"} date={analysis.createdAt}>
                <ListDetails list={settings.list} canManageTemplate={canManageTemplate} />
              </Details>
            ) : null}
          </Setting>
          <Setting label="Plans retenus">
            {analysis.plans.length > 0 ? (
              <ul className="space-y-1">
                {analysis.plans.map((plan, index) => (
                  <li key={index} className="wrap-anywhere">{plan.name} <span className="text-xs text-muted-foreground">· {describeTakeoffRequestPages(plan.pages)}</span></li>
                ))}
              </ul>
            ) : "Aucun périmètre enregistré"}
          </Setting>
          {settings && settings.models.length > 0 ? <Setting label="Modèle IA">{settings.models.join(" · ")}</Setting> : null}
        </dl>
        {error ? (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
            <p className="text-muted-foreground">Réglages momentanément indisponibles.</p>
            <Button size="sm" variant="outline" onClick={() => void mutate()}>Relire les réglages</Button>
          </div>
        ) : !settings ? <p role="status" className="text-sm text-muted-foreground">Chargement des réglages…</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          {reviews.length === 1 ? reviewLink(reviews[0], "Revoir les quantités") : reviews.map((job) => reviewLink(job, `Quantités · ${job.label}`))}
          <a className="journey-text-action [&>svg]:size-3.5" href="#postes-du-metre">Voir les postes de l’affaire <ArrowDown aria-hidden="true" /></a>
        </div>
      </div>
    </JourneyPanel>
  );
}

export function TakeoffAnalysisOverview({ projectId, viewerKey, current, history, standaloneJobs, describeStatus,
  canManageTemplate, pageControls, loading }: {
  projectId: string;
  viewerKey: string;
  current: TakeoffRequestActivity | null;
  history: TakeoffRequestActivity[];
  standaloneJobs: StandaloneJob[];
  describeStatus: (request: TakeoffRequestActivity) => string;
  canManageTemplate: boolean;
  pageControls: ReactNode;
  loading: boolean;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const analyses = [...(current ? [current] : []), ...history.filter((entry) => entry.id !== current?.id)]
    .map((entry) => fromRequest(entry, describeStatus)).concat(standaloneJobs.map(fromJob))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const analysisKey = (analysis: Analysis) => `${analysis.kind}:${analysis.id}`;
  const selected = analyses.find((analysis) => analysisKey(analysis) === selectedKey) ?? analyses[0];

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <JourneyPanel headingId="takeoff-overview-history" title="Historique">
        <div className="journey-panel-body space-y-2">
          {analyses.length > 0 ? (
            <ul className="space-y-2">
              {analyses.map((analysis) => (
                <li key={analysisKey(analysis)}>
                  <Button variant="outline" aria-pressed={analysis === selected}
                    className="h-auto min-h-11 w-full justify-start gap-3 whitespace-normal px-3 py-2.5 text-left aria-pressed:border-primary aria-pressed:bg-primary/5"
                    onClick={() => setSelectedKey(analysisKey(analysis))}>
                    <FileText className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 space-y-0.5">
                      <time className="block font-medium" dateTime={analysis.createdAt}>{formatTakeoffCompletionDate(analysis.createdAt)}</time>
                      {analysis.plans.length > 0 ? (
                        <span className="block truncate text-xs text-muted-foreground">{analysis.plans.map(({ name }) => name).join(" · ")}</span>
                      ) : null}
                      <span className="block text-xs text-muted-foreground">{analysis.status}</span>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">{loading ? "Chargement de l’historique…" : "Aucune analyse enregistrée."}</p>}
          {pageControls}
        </div>
      </JourneyPanel>
      {selected ? <SelectedAnalysis key={analysisKey(selected)} projectId={projectId} viewerKey={viewerKey} analysis={selected}
        canManageTemplate={canManageTemplate} /> : null}
    </div>
  );
}
