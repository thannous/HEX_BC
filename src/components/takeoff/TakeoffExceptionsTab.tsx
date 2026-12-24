"use client";

import Link from "next/link";
import { useCallback, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";

import {
  fetchTakeoffRiskRadar,
  listTakeoffJobs,
} from "@/lib/takeoff/client";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/layout/empty-state";
import { JobsTableSkeleton } from "./takeoff-job-list-shared";
import { CircleAlertIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";
import { NativeSelect } from "@/components/ui/native-select";
import { FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

type Props = {
  projectId: string;
  versionId?: string | null;
};

const SEVERITY_LABELS = {
  all: "Toutes severites",
  info: "Info",
  warning: "Attention",
  critical: "Critique",
} as const;

const STATUS_LABELS = {
  all: "Tous statuts",
  to_process: "À traiter",
  assumed: "Assumé",
  false_positive: "Faux positif",
} as const;

const SEVERITY_VARIANTS = {
  info: "info",
  warning: "warning",
  critical: "danger",
} as const;

const STATUS_VARIANTS = {
  to_process: "warning",
  assumed: "success",
  false_positive: "neutral",
} as const;

async function findLatestComparableJob(projectId: string, versionId?: string | null) {
  let hasVersionlessJob = false;
  const limit = 20;
  for (let offset = 0; ; offset += limit) {
    const { jobs, pagination } = await listTakeoffJobs({
      project_id: projectId, estimate_version_id: versionId ?? undefined, limit, offset,
    });
    const job = jobs.find((entry) => entry.estimate_version_id !== null
      && (entry.status === "completed" || entry.status === "applied"));
    hasVersionlessJob ||= jobs.some((entry) => entry.estimate_version_id === null);
    if (job || jobs.length === 0 || offset + limit >= pagination.total) {
      return { job, hasVersionlessJob };
    }
  }
}

export default function TakeoffExceptionsTab({ projectId, versionId }: Props) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [isFilterPending, startFilterTransition] = useTransition();

  const severityFilter =
    (searchParams.get("riskSeverity") as
      | "all"
      | "info"
      | "warning"
      | "critical"
      | null) ?? "all";
  const statusFilter =
    (searchParams.get("riskStatus") as
      | "all"
      | "to_process"
      | "assumed"
      | "false_positive"
      | null) ?? "to_process";

  const updateFilters = useCallback(
    (updates: {
      riskSeverity?: "all" | "info" | "warning" | "critical";
      riskStatus?:
        | "all"
        | "to_process"
        | "assumed"
        | "false_positive";
    }) => {
      const params = new URLSearchParams(searchParams.toString());

      if (updates.riskSeverity) {
        if (updates.riskSeverity === "all") {
          params.delete("riskSeverity");
        } else {
          params.set("riskSeverity", updates.riskSeverity);
        }
      }

      if (updates.riskStatus) {
        if (updates.riskStatus === "to_process") {
          params.delete("riskStatus");
        } else {
          params.set("riskStatus", updates.riskStatus);
        }
      }

      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const { data: jobsData } = useSWR(
    ["exceptions-latest-job", projectId, versionId ?? "latest"],
    () => findLatestComparableJob(projectId, versionId)
  );

  const latestJob = jobsData?.job;
  const comparisonVersionId = latestJob?.estimate_version_id;

  const { data: radarData, isLoading } = useSWR(
    latestJob && comparisonVersionId
      ? [
          "exceptions-risk-radar",
          latestJob.id,
          comparisonVersionId,
          severityFilter,
          statusFilter,
        ]
      : null,
    () =>
      latestJob && comparisonVersionId
        ? fetchTakeoffRiskRadar(latestJob.id, {
            version_id: comparisonVersionId,
            severity: severityFilter !== "all" ? severityFilter : null,
            status: statusFilter !== "all" ? statusFilter : null,
          })
        : null
  );

  if (isLoading || (!jobsData && !latestJob)) {
    return <JobsTableSkeleton />;
  }

  if (!latestJob && jobsData?.hasVersionlessJob) {
    return <EmptyState title="Comparaison au devis disponible à l’envoi." />;
  }

  if (!latestJob || !radarData || radarData.items.length === 0) {
    return (
      <EmptyState
        icon={<CircleAlertIcon aria-hidden="true" />}
        title="Aucune exception"
        description="Aucun signal de risque ne remonte pour cette version."
      />
    );
  }

  const { summary } = radarData;

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-4">
        <Badge variant="warning">{summary.to_process_count} à traiter</Badge>
        <Badge variant="success">{summary.assumed_count} assumés</Badge>
        <Badge variant="danger">{summary.critical_count} critiques</Badge>
        <Badge variant="info">Score affaire {summary.project_score}/100</Badge>
        <Badge variant="neutral" className="h-auto max-w-full whitespace-normal py-1 text-left">
          {summary.top_causes.length > 0
            ? summary.top_causes.join(" · ")
            : "Aucune cause dominante"}
        </Badge>
      </div>

      <Card className="mb-4 p-card">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-end lg:flex lg:flex-wrap">
          <div className="min-w-0">
            <FieldLabel htmlFor="exceptions-severity-filter" className="mb-2">
              Sévérité
            </FieldLabel>
            <NativeSelect
              id="exceptions-severity-filter"
              size="sm" className="h-11 w-full min-w-0 sm:h-9 lg:min-w-[180px]"
              value={severityFilter}
              onChange={(event) => {
                const nextValue = event.target.value as typeof severityFilter;
                startFilterTransition(() => {
                  updateFilters({ riskSeverity: nextValue });
                });
              }}
            >
              {Object.entries(SEVERITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div className="min-w-0">
            <FieldLabel htmlFor="exceptions-status-filter" className="mb-2">
              Statut
            </FieldLabel>
            <NativeSelect
              id="exceptions-status-filter"
              size="sm" className="h-11 w-full min-w-0 sm:h-9 lg:min-w-[180px]"
              value={statusFilter}
              onChange={(event) => {
                const nextValue = event.target.value as typeof statusFilter;
                startFilterTransition(() => {
                  updateFilters({ riskStatus: nextValue });
                });
              }}
            >
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </div>

          <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-1">
            {plural(radarData.items.length, "signal", "signaux")}
            {isFilterPending ? " · filtrage…" : ""}
          </p>
        </div>
      </Card>

      <div className="space-y-4 sm:hidden">
        {radarData.items.map((item) => (
          <article
            key={item.alert_id}
            className="rounded-card border border-border bg-surface p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                {item.scope_label}
              </p>
              <div className="flex flex-wrap gap-2">
                <Badge variant={SEVERITY_VARIANTS[item.severity]} size="sm">
                  {SEVERITY_LABELS[item.severity]}
                </Badge>
                <Badge variant={STATUS_VARIANTS[item.status]} size="sm">
                  {STATUS_LABELS[item.status]}
                </Badge>
              </div>
            </div>
            <h3 className="mt-4 text-sm font-semibold text-foreground">
              {item.cause_label}
            </h3>
            {item.reason_labels[0] ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {item.reason_labels[0]}
              </p>
            ) : null}
            {item.provenance[0] ? (
              <p className="mt-4 text-xs text-muted-foreground">
                {item.provenance[0].label} · {item.provenance[0].source}
              </p>
            ) : null}
            {item.line_id ? (
              <Link
                href={takeoffReviewHref({ projectId, jobId: latestJob.id, versionId: latestJob.estimate_version_id, line: item.line_id })}
                className={cn(buttonVariants({ variant: "outline" }), "mt-4 w-full justify-center")}
              >
                Revoir ce signal
              </Link>
            ) : (
              <p className="mt-4 text-xs font-medium text-muted-foreground">
                Signal au niveau de l&apos;affaire
              </p>
            )}
          </article>
        ))}
      </div>

      <Card className="hidden overflow-hidden sm:block">
        <div className="relative overflow-x-auto" role="region" aria-label="Exceptions" tabIndex={0}>
          <table className="data-table w-full">
            <thead>
              <tr>
                <th>Périmètre</th>
                <th>Cause</th>
                <th>Sévérité</th>
                <th>Statut</th>
                <th>Provenance</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {radarData.items.map((item) => (
                <tr key={item.alert_id}>
                  <td className="font-medium text-foreground">
                    {item.scope_label}
                  </td>
                  <td>
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-foreground">
                        {item.cause_label}
                      </p>
                      {item.reason_labels[0] ? (
                        <p className="text-xs text-muted-foreground">
                          {item.reason_labels[0]}
                        </p>
                      ) : null}
                    </div>
                  </td>
                  <td>
                    <Badge variant={SEVERITY_VARIANTS[item.severity]} size="sm">
                      {SEVERITY_LABELS[item.severity]}
                    </Badge>
                  </td>
                  <td>
                    <Badge variant={STATUS_VARIANTS[item.status]} size="sm">
                      {STATUS_LABELS[item.status]}
                    </Badge>
                  </td>
                  <td>
                    {item.provenance[0] ? (
                      <div className="text-xs text-muted-foreground">
                        <p>{item.provenance[0].label}</p>
                        <p className="text-muted-foreground">
                          {item.provenance[0].source}
                        </p>
                      </div>
                    ) : (
                      <span className="text-subtle-foreground">-</span>
                    )}
                  </td>
                  <td>
                    {item.line_id ? (
                      <Link
                        href={takeoffReviewHref({ projectId, jobId: latestJob.id, versionId: latestJob.estimate_version_id, line: item.line_id })}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Revoir
                      </Link>
                    ) : (
                      <span className="text-xs text-subtle-foreground">
                        Vue affaire
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
