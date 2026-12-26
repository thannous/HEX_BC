"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { DownloadIcon } from "lucide-react";
import useSWR from "swr";

import { ListPagination } from "@/components/catalogue/ListPagination";
import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { FilterPill, FilterRow, FilterSearch } from "@/components/TableFilterBar";
import type { MultiSelectFilterConfig } from "@/components/TableFilterBar/types";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { COUNT_FORMAT } from "@/lib/format/fr";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

type CurrentAnomalyRow = {
  versionId: string;
  versionLabel: string;
  projectName: string;
  ownerUserId: string;
  ownerName: string;
  flagKey: string;
  flagLabel: string;
  severity: "blocking" | "warning";
  itemCount: number;
};

type AnomalySummary = {
  totalAnomalies: number;
  blockingCount: number;
  warningCount: number;
  estimatesAffected: number;
  estimatesTotal: number;
};

type CurrentAnomalyData = {
  summary: AnomalySummary;
  currentAnomalies: CurrentAnomalyRow[];
  ownerOptions: { id: string; name: string }[];
  pagination: {
    page: number;
    size: 25 | 50 | 100;
    totalItems: number;
    totalPages: number;
  };
};

type TrendPeriod = {
  period: string;
  opened: number;
  resolved: number;
};

type TrendData = {
  trend: TrendPeriod[];
  avgResolution: {
    flagKey: string;
    flagLabel: string;
    avgDays: number;
  }[];
};

type ApiEnvelope<T> = {
  ok?: boolean;
  data?: T;
  error?: { message?: string };
};

const PAGE_SIZES = [25, 50, 100] as const;
const FLAG_TYPE_FILTER: MultiSelectFilterConfig = {
  type: "multi-select",
  key: "flag_types",
  label: "Types d’anomalies",
  placeholder: "Tous les types",
  options: [
    { value: "missing_price", label: "Prix manquant" },
    { value: "missing_quantity", label: "Quantité manquante" },
    { value: "missing_labor_time", label: "Temps de main-d’œuvre manquant" },
    { value: "missing_labor_role", label: "Rôle de main-d’œuvre manquant" },
    { value: "line_nature_mismatch", label: "Nature de ligne incohérente" },
    { value: "supplier_price_outdated", label: "Prix fournisseur obsolète" },
    { value: "labor_split_incomplete", label: "Répartition MO incomplète" },
    { value: "price_outlier", label: "Prix atypique" },
    { value: "quantity_outlier", label: "Quantité atypique" },
    { value: "imposed_pu_below_computed", label: "PU imposé sous le PU calculé" },
    { value: "imposed_pu_below_cost", label: "PU imposé sous le déboursé" },
  ],
};

const MONTH_FORMAT = new Intl.DateTimeFormat("fr-FR", { month: "short", year: "numeric", timeZone: "UTC" });

/** « 2026-12 » reads « déc. 2026 ». */
function monthLabel(period: string) {
  const month = new Date(`${period}-01T00:00:00Z`);
  return Number.isNaN(month.getTime()) ? period : MONTH_FORMAT.format(month);
}

type FetchKey = readonly [string, string, string];

async function fetcher<T>([, , url]: FetchKey): Promise<T> {
  const response = await fetch(url);
  const json = (await response.json().catch(() => null)) as ApiEnvelope<unknown> | null;
  if (!response.ok || !json?.ok) {
    throw new Error(json?.error?.message ?? "Erreur lors du chargement.");
  }
  return json.data as T;
}

function useDebouncedValue(value: string, delay: number) {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => setDebouncedValue(value), delay);
    return () => window.clearTimeout(timeoutId);
  }, [delay, value]);

  return debouncedValue;
}

function SeverityBadge({ severity }: { severity: CurrentAnomalyRow["severity"] }) {
  return (
    <Badge variant={severity === "blocking" ? "danger" : "warning"}>
      {severity === "blocking" ? "Bloquant" : "Avertissement"}
    </Badge>
  );
}

function TrendChart({ data }: { data: TrendPeriod[] }) {
  if (data.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-center text-sm text-muted-foreground">
        Aucune donnée sur la période.
      </div>
    );
  }

  const maxValue = Math.max(...data.flatMap((item) => [item.opened, item.resolved]), 1);
  const chartWidth = 600;
  const chartHeight = 200;
  const groupWidth = chartWidth / data.length;
  const barWidth = Math.min(48, Math.max(groupWidth * 0.35, 4));

  return (
    <div
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      role="region"
      aria-label="Graphique de la tendance mensuelle"
      tabIndex={0}
    >
      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight + 30}`}
        className="mx-auto block max-h-48 w-full min-w-[36rem]"
        role="img"
        aria-label="Tendance mensuelle des anomalies ouvertes et résolues"
      >
        {data.map((item, index) => {
          const x = index * groupWidth + groupWidth / 2 - barWidth - 1;
          const openedHeight = (item.opened / maxValue) * chartHeight;
          const resolvedHeight = (item.resolved / maxValue) * chartHeight;
          return (
            <g key={item.period}>
              <rect
                x={x}
                y={chartHeight - openedHeight}
                width={barWidth}
                height={openedHeight}
                className="fill-danger"
                rx={2}
              />
              <rect
                x={x + barWidth + 2}
                y={chartHeight - resolvedHeight}
                width={barWidth}
                height={resolvedHeight}
                className="fill-success"
                rx={2}
              />
              <text
                x={index * groupWidth + groupWidth / 2}
                y={chartHeight + 20}
                textAnchor="middle"
                className="fill-muted-foreground text-micro"
              >
                {monthLabel(item.period)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert variant="danger" action={<Button variant="outline" size="sm" onClick={onRetry}>Réessayer</Button>}>
      {message}
    </Alert>
  );
}

export function AnomalyHistoryClient({ tenantId }: { tenantId: string }) {
  const fieldId = useId();
  const [selectedFlagTypes, setSelectedFlagTypes] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [search, setSearch] = useState("");
  const [ownerUserId, setOwnerUserId] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(search, 300);

  const currentParams = useMemo(() => {
    const params = new URLSearchParams({
      view: "current",
      page: String(page),
      size: String(pageSize),
    });
    if (selectedFlagTypes.length > 0) {
      params.set("flag_types", selectedFlagTypes.join(","));
    }
    if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
    if (ownerUserId) params.set("owner_user_id", ownerUserId);
    return params;
  }, [debouncedSearch, ownerUserId, page, pageSize, selectedFlagTypes]);

  const trendParams = useMemo(() => {
    const params = new URLSearchParams({ view: "trend" });
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    return params;
  }, [dateFrom, dateTo]);

  const currentUrl = `/api/admin/anomaly-history?${currentParams.toString()}`;
  const trendUrl = `/api/admin/anomaly-history?${trendParams.toString()}`;
  const {
    data: currentData,
    error: currentError,
    isLoading: isCurrentLoading,
    isValidating: isCurrentValidating,
    mutate: mutateCurrent,
  } = useSWR<CurrentAnomalyData>(
    ["anomaly-history-current", tenantId, currentUrl] as const,
    fetcher,
    { keepPreviousData: true }
  );
  const {
    data: trendData,
    error: trendError,
    isLoading: isTrendLoading,
    isValidating: isTrendValidating,
    mutate: mutateTrend,
  } = useSWR<TrendData>(
    ["anomaly-history-trend", tenantId, trendUrl] as const,
    fetcher,
    { keepPreviousData: true }
  );

  function updateCurrentFilters(action: () => void) {
    setPage(1);
    action();
  }

  function resetCurrentFilters() {
    setSearch("");
    setOwnerUserId("");
    setSelectedFlagTypes([]);
    setPage(1);
  }

  async function handleExportCsv() {
    setExportError(null);
    setIsExporting(true);
    try {
      const params = new URLSearchParams(currentParams);
      params.delete("view");
      params.delete("page");
      params.delete("size");
      params.set("format", "csv");
      const response = await fetch(`/api/admin/anomaly-history?${params.toString()}`);
      if (!response.ok) throw new Error("L'export CSV a échoué.");

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "historique-anomalies.csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(userErrorMessage(error, "Impossible d'exporter le fichier CSV."));
    } finally {
      setIsExporting(false);
    }
  }

  const hasCurrentFilters =
    search.trim().length > 0 || ownerUserId.length > 0 || selectedFlagTypes.length > 0;
  const currentRows = currentData?.currentAnomalies ?? [];
  const pagination = currentData?.pagination;
  const owners = currentData?.ownerOptions ?? [];
  // One owner for the whole list (or the one chosen above): a column that repeats it on every row tells nothing.
  const showOwner = !ownerUserId && owners.length > 1;

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Historique des anomalies" },
        ]}
        title="Historique des anomalies"
        actions={
          <Button
            variant="outline"
            onClick={() => void handleExportCsv()}
            disabled={isExporting || (isCurrentLoading && !currentData)}
            leftIcon={<DownloadIcon aria-hidden="true" />}
          >
            {isExporting ? "Export en cours…" : "Exporter CSV"}
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        {exportError ? <Alert variant="danger">{exportError}</Alert> : null}

        {currentData ? (
          <KeyFigureGrid framed label="Synthèse des anomalies">
            <KeyFigure label="Anomalies" value={COUNT_FORMAT.format(currentData.summary.totalAnomalies)} />
            <KeyFigure label="Bloquantes" value={COUNT_FORMAT.format(currentData.summary.blockingCount)} tone={currentData.summary.blockingCount > 0 ? "danger" : "default"} />
            <KeyFigure label="Avertissements" value={COUNT_FORMAT.format(currentData.summary.warningCount)} tone={currentData.summary.warningCount > 0 ? "warning" : "default"} />
            <KeyFigure
              label="Devis concernés"
              value={`${currentData.summary.estimatesAffected} / ${currentData.summary.estimatesTotal}`}
            />
          </KeyFigureGrid>
        ) : null}

        <RegisterCard
          flush
          title="Anomalies courantes"
          className={cn("transition-opacity", isCurrentValidating && currentData && "opacity-60")}
        >
          <FilterRow
            label="Filtres des anomalies"
            count={!pagination ? undefined : pagination.totalItems > 0 ? plural(pagination.totalItems, "résultat")
              // The empty list already says it on screen: announced only.
              : <span className="sr-only">0 résultat</span>}
            // An empty result has the same way out in its place.
            onClear={hasCurrentFilters && currentRows.length > 0 ? resetCurrentFilters : undefined}
          >
            <FilterSearch
              value={search}
              onChange={(value) => updateCurrentFilters(() => setSearch(value))}
              placeholder="Rechercher un projet ou une version…"
            />
            <NativeSelect
              id="anomaly-owner"
              size="sm"
              aria-label="Chiffreur"
              value={ownerUserId}
              onChange={(event) => updateCurrentFilters(() => setOwnerUserId(event.target.value))}
            >
              <option value="">Tous les chiffreurs</option>
              {owners.map((owner) => (
                <option key={owner.id} value={owner.id}>{owner.name}</option>
              ))}
            </NativeSelect>
            <FilterPill
              config={FLAG_TYPE_FILTER}
              value={selectedFlagTypes}
              onChange={(value) => updateCurrentFilters(() => setSelectedFlagTypes(value as string[]))}
              onClear={() => updateCurrentFilters(() => setSelectedFlagTypes([]))}
            />
          </FilterRow>
          <div aria-busy={isCurrentValidating}>
            {isCurrentLoading && !currentData ? (
              <LoadingState label="Chargement des anomalies…" className="min-h-40" />
            ) : currentError && !currentData ? (
              <div className="p-6">
                <LoadError
                  message={userErrorMessage(currentError, "Impossible de charger les anomalies.")}
                  onRetry={() => void mutateCurrent()}
                />
              </div>
            ) : currentRows.length === 0 ? (
              <EmptyState
                variant="plain"
                title={hasCurrentFilters ? "Aucun résultat" : "Aucune anomalie détectée"}
                action={hasCurrentFilters
                  ? <Button variant="outline" onClick={resetCurrentFilters}>Réinitialiser les filtres</Button>
                  : undefined}
              />
            ) : (
              <>
                <div className="md:hidden">
                  {currentRows.map((row) => (
                    <article key={`${row.versionId}-${row.flagKey}`} className="border-t border-border-subtle p-4 first:border-t-0">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <Link href={`/dashboard/estimates/${row.versionId}`} className="font-semibold text-primary hover:underline">
                            {row.versionLabel}
                          </Link>
                          <p className="mt-1 [overflow-wrap:anywhere] text-sm font-medium text-foreground">{row.projectName}</p>
                        </div>
                        <SeverityBadge severity={row.severity} />
                      </div>
                      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 text-sm">
                        <div>
                          <dt className="text-xs text-muted-foreground">Anomalie</dt>
                          <dd className="mt-1 text-foreground">{row.flagLabel}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Lignes</dt>
                          <dd className="mt-1 font-semibold tabular-nums text-foreground">{row.itemCount}</dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-xs text-muted-foreground">Chiffreur</dt>
                          <dd className="mt-1 text-foreground">{row.ownerName}</dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>

                <RegisterTableScroll label="Liste des anomalies courantes" className="hidden md:block">
                  <table className="register-table" data-register="synthese">
                    <thead>
                      <tr>
                        <th scope="col">Devis</th>
                        <th scope="col">Projet</th>
                        {showOwner ? <th scope="col">Chiffreur</th> : null}
                        <th scope="col">Anomalie</th>
                        <th scope="col">Sévérité</th>
                        <th scope="col" data-figure>Lignes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {currentRows.map((row) => (
                        <tr key={`${row.versionId}-${row.flagKey}`}>
                          <td>
                            <Link href={`/dashboard/estimates/${row.versionId}`} className="flex max-w-40 items-center font-semibold text-primary hover:underline pointer-coarse:min-h-11">
                              <OneLine className="typo-data">{row.versionLabel}</OneLine>
                            </Link>
                          </td>
                          <td className="w-full max-w-0 min-w-32"><OneLine>{row.projectName}</OneLine></td>
                          {showOwner ? <td className="max-w-28 text-foreground-secondary"><OneLine>{row.ownerName}</OneLine></td> : null}
                          <td className="text-foreground-secondary">{row.flagLabel}</td>
                          <td><SeverityBadge severity={row.severity} /></td>
                          <td data-figure>{row.itemCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </RegisterTableScroll>
              </>
            )}
          </div>

          {pagination ? (
            <ListPagination
              label="Pagination des anomalies"
              itemsLabel="Anomalies"
              page={pagination.page}
              totalPages={pagination.totalPages}
              total={pagination.totalItems}
              pageSize={pageSize}
              pageSizes={PAGE_SIZES}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          ) : null}
        </RegisterCard>

        <RegisterCard
          title="Tendance mensuelle"
          actions={
            <>
              {([["from", "Du", dateFrom, setDateFrom], ["to", "Au", dateTo, setDateTo]] as const).map(([key, label, value, onChange]) => (
                <Field key={key} orientation="horizontal" className="w-auto gap-2">
                  <FieldLabel htmlFor={`${fieldId}-date-${key}`} className="text-xs">{label}</FieldLabel>
                  <Input
                    id={`${fieldId}-date-${key}`}
                    type="date"
                    size="sm"
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                    className="pointer-coarse:min-h-11"
                  />
                </Field>
              ))}
            </>
          }
        >
          <div aria-busy={isTrendValidating}>
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-2"><span aria-hidden="true" className="size-3 rounded-tag bg-danger" />Ouvertes</span>
              <span className="flex items-center gap-2"><span aria-hidden="true" className="size-3 rounded-tag bg-success" />Résolues</span>
            </div>

            {trendError && !trendData ? (
              <div className="mt-4">
                <LoadError message={userErrorMessage(trendError, "Impossible de charger la tendance.")} onRetry={() => void mutateTrend()} />
              </div>
            ) : isTrendLoading && !trendData ? (
              <LoadingState label="Chargement de la tendance…" className="h-48" />
            ) : (
              <div className={cn("mt-4 transition-opacity", isTrendValidating && "opacity-60")}>
                <TrendChart data={trendData?.trend ?? []} />
              </div>
            )}
          </div>
        </RegisterCard>

        {trendData?.avgResolution.length ? (
          <RegisterCard flush title="Temps moyen de résolution">
            <RegisterTableScroll label="Temps moyen de résolution par type d’anomalie">
              <table className="register-table" data-register="synthese">
                <thead>
                  <tr>
                    <th scope="col">Type d’anomalie</th>
                    <th scope="col" data-figure>Jours</th>
                  </tr>
                </thead>
                <tbody>
                  {trendData.avgResolution.map((row) => (
                    <tr key={row.flagKey}>
                      <td>{row.flagLabel}</td>
                      <td data-figure>{row.avgDays.toLocaleString("fr-FR")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </RegisterTableScroll>
          </RegisterCard>
        ) : null}
      </div>
    </div>
  );
}
