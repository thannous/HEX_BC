"use client";

import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/layout/page-header";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { usePathname, useSearchParams } from "next/navigation";
import { useActionFeedback, useFeedbackRouter as useRouter } from "@/components/navigation/NavigationFeedback";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";

import { duplicateEstimateVersion } from "@/lib/estimates/version-variant-client";
import { fetchEstimateList, type EstimateListItem } from "@/lib/estimates/version-list-client";
import { estimateListRefreshInterval } from "@/lib/estimates/list-refresh";
import type { EstimateStatus } from "@/lib/estimates/status";
import { formatDay, formatPercent } from "@/lib/format/fr";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import {
  formatCurrency,
  normalizeEstimateCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import { useTableFilter } from "@/components/TableFilterBar/useTableFilter";
import { FilterRow } from "@/components/TableFilterBar/FilterRow";
import { FilterSearch } from "@/components/TableFilterBar/FilterSearch";
import { SortControl } from "@/components/TableFilterBar/SortControl";
import { ResultCount } from "@/components/TableFilterBar/ResultCount";
import { EstimateStatusChips } from "@/components/estimates/EstimateStatusChips";
import type { SortOption } from "@/components/TableFilterBar/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { NativeSelect } from "@/components/ui/native-select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Alert } from "@/components/ui/alert";
import { InfoPopover } from "@/components/ui/info-popover";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { ListPagination } from "@/components/catalogue/ListPagination";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChevronDownIcon, CopyIcon, EyeIcon, PlusIcon, PrinterIcon, RefreshCwIcon, SquarePenIcon } from "lucide-react";
import styles from "./estimates-list.module.css";

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
type PageSizeOption = (typeof PAGE_SIZE_OPTIONS)[number];
const DEFAULT_PAGE_SIZE: PageSizeOption = 20;
const PAGE_SIZE_STORAGE_KEY = "estimates-page-size";

function readStoredPageSize(): PageSizeOption {
  try {
    const stored = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    if (PAGE_SIZE_OPTIONS.includes(stored as PageSizeOption)) return stored as PageSizeOption;
  } catch { /* ignore */ }
  return DEFAULT_PAGE_SIZE;
}

const SEARCH_LABEL = "Affaire ou client…";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CURRENCY: SupportedEstimateCurrency = "EUR";

const DATE_RANGE_OPTIONS = [
  { value: "all", label: "Toutes les dates" },
  { value: "month", label: "Ce mois-ci" },
  { value: "quarter", label: "Ce trimestre" },
  { value: "year", label: "Cette année" },
] as const;

type DateRange = (typeof DATE_RANGE_OPTIONS)[number]["value"];

const ALL_STATUSES: EstimateStatus[] = [
  "draft",
  "sending",
  "sent",
  "accepted",
  "archived",
];
const SORT_OPTIONS: SortOption[] = [
  { key: "updatedAt", label: "Mise à jour", defaultDirection: "desc" },
  { key: "totalHtCents", label: "Montant HT", defaultDirection: "desc" },
  { key: "projectName", label: "Nom de l’affaire", defaultDirection: "asc" },
];

function resolveEstimateCurrency(estimate: EstimateListItem): SupportedEstimateCurrency {
  const maybeCurrency = (estimate as EstimateListItem & { currency?: string | null })
    .currency;
  return normalizeEstimateCurrency(maybeCurrency) ?? DEFAULT_CURRENCY;
}

function additionalTitle(estimate: EstimateListItem) {
  const title = estimate.title?.trim();
  return title !== estimate.projectName.trim() ? title : undefined;
}

function parseStatusParam(param: string | null): EstimateStatus[] {
  if (!param) return [];
  return param.split(",").filter((s): s is EstimateStatus => ALL_STATUSES.includes(s as EstimateStatus));
}

function getExpirationDate(estimate: EstimateListItem): Date | null {
  if (!estimate.dateDevis || estimate.validiteJours == null) return null;
  const d = new Date(estimate.dateDevis);
  d.setDate(d.getDate() + estimate.validiteJours);
  return d;
}

type ExpirationState = "expired" | "expiring_soon" | null;

function getExpirationState(estimate: EstimateListItem, now: Date): ExpirationState {
  if (
    estimate.status === "draft" ||
    estimate.status === "sending" ||
    estimate.status === "archived"
  ) {
    return null;
  }
  const expDate = getExpirationDate(estimate);
  if (!expDate) return null;
  if (expDate.getTime() < now.getTime()) return "expired";
  if (expDate.getTime() - now.getTime() <= SEVEN_DAYS_MS) return "expiring_soon";
  return null;
}

function filterByDateRange(items: EstimateListItem[], range: DateRange): EstimateListItem[] {
  if (range === "all") return items;
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();

  let start: Date;
  if (range === "month") {
    start = new Date(year, month, 1);
  } else if (range === "quarter") {
    const quarterStart = month - (month % 3);
    start = new Date(year, quarterStart, 1);
  } else {
    start = new Date(year, 0, 1);
  }

  return items.filter((e) => {
    const d = e.updatedAt ? new Date(e.updatedAt) : null;
    return d && d >= start;
  });
}

export default function EstimatesPage() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const runWithFeedback = useActionFeedback();
  const [actionError, setActionError] = useState<string | null>(null);

  const initialQ = searchParams.get("q") ?? "";
  const initialStatus = parseStatusParam(searchParams.get("status"));
  const initialSort = searchParams.get("sort") ?? "updatedAt";
  const initialDir = (searchParams.get("dir") ?? "desc") as "asc" | "desc";
  const initialPage = Math.max(1, Number(searchParams.get("page")) || 1);

  // Status chip selection (separate from useTableFilter's multi-select)
  const [selectedStatuses, setSelectedStatuses] = useState<EstimateStatus[]>(initialStatus);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const [pageSize, setPageSize] = useState<PageSizeOption>(DEFAULT_PAGE_SIZE);
  const [pageSizeReady, setPageSizeReady] = useState(false);
  const [dateRange, setDateRange] = useState<DateRange>("all");

  // Hydrate pageSize from URL or localStorage (avoid SSR mismatch)
  useEffect(() => {
    const urlSize = Number(searchParams.get("size"));
    if (PAGE_SIZE_OPTIONS.includes(urlSize as PageSizeOption)) {
      setPageSize(urlSize as PageSizeOption);
    } else {
      setPageSize(readStoredPageSize());
    }
    setPageSizeReady(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchEstimates = useCallback(async () => fetchEstimateList(), []);

  const {
    data: rawEstimates = [],
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<EstimateListItem[]>("estimate-list", fetchEstimates, {
    refreshInterval: estimateListRefreshInterval,
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const statusFilteredData = useMemo(() => {
    let data: EstimateListItem[];
    if (selectedStatuses.length === 0) {
      // No chip selected = show all except archived (default behavior)
      data = rawEstimates.filter((e) => e.status !== "archived");
    } else {
      data = rawEstimates.filter((e) => selectedStatuses.includes(e.status));
    }
    return filterByDateRange(data, dateRange);
  }, [rawEstimates, selectedStatuses, dateRange]);

  const metrics = useMemo(() => {
    const now = new Date();
    const nonArchived = rawEstimates.filter((e) => e.status !== "archived");
    const totalHtByCurrencyMap = new Map<SupportedEstimateCurrency, number>();
    nonArchived.forEach((estimate) => {
      const currency = resolveEstimateCurrency(estimate);
      totalHtByCurrencyMap.set(
        currency,
        (totalHtByCurrencyMap.get(currency) ?? 0) + estimate.totalHtCents
      );
    });
    const totalHtByCurrency = Array.from(totalHtByCurrencyMap.entries())
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([currency, totalHtCents]) => ({
        currency,
        totalHtCents,
      }));

    const acceptedCount = nonArchived.filter((e) => e.status === "accepted").length;
    const sentCount = nonArchived.filter((e) => e.status === "sent").length;
    const submittedTotal = sentCount + acceptedCount;
    const acceptanceRate = submittedTotal > 0
      ? Math.round((acceptedCount / submittedTotal) * 100)
      : null;
    const expiringSoon = nonArchived.filter((e) => {
      const state = getExpirationState(e, now);
      return state === "expiring_soon" || state === "expired";
    }).length;

    return {
      total: rawEstimates.length,
      totalHtByCurrency,
      acceptanceRate,
      expiringSoon,
    };
  }, [rawEstimates]);

  // Status counts from raw data (unfiltered)
  const statusCounts = useMemo(() => {
    const counts: Record<EstimateStatus, number> = {
      draft: 0,
      sending: 0,
      sent: 0,
      accepted: 0,
      archived: 0,
    };
    for (const e of rawEstimates) {
      if (counts[e.status] !== undefined) {
        counts[e.status]++;
      }
    }
    return counts;
  }, [rawEstimates]);

  const {
    filteredData,
    totalCount,
    filteredCount,
    searchValue,
    setSearchValue,
    isSearchPending,
    clearAllFilters,
    activeFilterCount,
    sortState,
    setSort,
    toggleSortDirection,
  } = useTableFilter<EstimateListItem>({
    data: statusFilteredData,
    searchConfig: {
      placeholder: SEARCH_LABEL,
      fields: ["projectName", "projectClient"],
    },
    sortOptions: SORT_OPTIONS,
    defaultSort: { key: initialSort, direction: initialDir },
    initialSearchValue: initialQ,
  });

  const filterCount = activeFilterCount + Number(selectedStatuses.length > 0) + Number(dateRange !== "all");
  const filtered = searchValue.length > 0 || filterCount > 0;
  const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));

  useEffect(() => {
    if (pageSizeReady && !isLoading && !loadError && currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages, pageSizeReady, isLoading, loadError]);

  const paginatedEstimates = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredData.slice(start, start + pageSize);
  }, [currentPage, pageSize, filteredData]);

  // Conditional column visibility (based on full filtered dataset for consistency across pages)
  const showDeviseColumn = useMemo(() => {
    if (filteredData.length === 0) return false;
    const currencies = new Set(filteredData.map(resolveEstimateCurrency));
    return currencies.size > 1;
  }, [filteredData]);

  const showClientColumn = useMemo(() => {
    return filteredData.some((e) => e.projectClient?.trim());
  }, [filteredData]);

  const prevSearchRef = useRef(searchValue);
  const prevStatusRef = useRef(selectedStatuses);
  const prevSortRef = useRef(sortState);
  const prevDateRangeRef = useRef(dateRange);

  useEffect(() => {
    if (
      prevSearchRef.current !== searchValue ||
      prevStatusRef.current !== selectedStatuses ||
      prevSortRef.current !== sortState ||
      prevDateRangeRef.current !== dateRange
    ) {
      setCurrentPage(1);
      prevSearchRef.current = searchValue;
      prevStatusRef.current = selectedStatuses;
      prevSortRef.current = sortState;
      prevDateRangeRef.current = dateRange;
    }
  }, [searchValue, selectedStatuses, sortState, dateRange]);

  useEffect(() => {
    if (!pageSizeReady) return;
    const params = new URLSearchParams();
    if (searchValue) params.set("q", searchValue);
    if (selectedStatuses.length > 0) params.set("status", selectedStatuses.join(","));
    if (sortState && sortState.key !== "updatedAt") params.set("sort", sortState.key);
    if (sortState && sortState.direction !== "desc") params.set("dir", sortState.direction);
    if (currentPage > 1) params.set("page", String(currentPage));
    if (pageSize !== DEFAULT_PAGE_SIZE) params.set("size", String(pageSize));

    const qs = params.toString();
    const currentQs = searchParams.toString();
    if (qs === currentQs) {
      return;
    }
    const newPath = qs ? `${pathname}?${qs}` : pathname;
    router.replace(newPath, { scroll: false });
  }, [searchValue, selectedStatuses, sortState, currentPage, pageSize, pageSizeReady, pathname, router, searchParams]);

  const handleDuplicate = useCallback(
    async (versionId: string) => {
      if (duplicatingId) return;
      setActionError(null);
      setDuplicatingId(versionId);

      try {
        const duplicatedVersionId = await duplicateEstimateVersion(versionId);
        router.push(`/dashboard/estimates/${duplicatedVersionId}/edit`);
        router.refresh();
      } catch (error) {
        setActionError(userErrorMessage(error, "Une erreur est survenue.", OUTCOME_UNKNOWN_MESSAGE));
      } finally {
        setDuplicatingId(null);
      }
    },
    [duplicatingId, router]
  );

  const handleClearAll = useCallback(() => {
    clearAllFilters();
    setSelectedStatuses([]);
    setDateRange("all");
  }, [clearAllFilters]);

  const handlePageSizeChange = useCallback((next: PageSizeOption) => {
    setPageSize(next);
    setCurrentPage(1);
    try {
      localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(next));
    } catch { /* ignore */ }
  }, []);

  return (
    <div className={styles.page} data-testid="estimate-list-page">
      <PageHeader
        className="mb-0"
        title="Chiffrages"
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" />}>
                Outils <ChevronDownIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                <DropdownMenuItem render={<Link href="/dashboard/analytics" />}>Tableau de bord</DropdownMenuItem>
                <DropdownMenuItem render={<Link href="/dashboard/estimates/templates" />}>Modèles de chiffrage</DropdownMenuItem>
                <DropdownMenuItem render={<Link href="/dashboard/estimates/assemblies" />}>Ouvrages</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Link className={buttonVariants({ variant: "primary" })} href="/dashboard/estimates/new">
              <PlusIcon aria-hidden="true" /> Nouveau chiffrage
            </Link>
          </>
        }
      />

      {!isLoading && rawEstimates.length > 0 ? (
        <KeyFigureGrid framed label="Synthèse des chiffrages">
          <KeyFigure label="Devis" value={metrics.total} />
          <KeyFigure
            label="Total HT"
            help={
              <InfoPopover size="sm" label="Aide : total HT" title="Total HT">
                Hors archivés, brouillons compris.
              </InfoPopover>
            }
            value={metrics.totalHtByCurrency.length > 0
              ? metrics.totalHtByCurrency.map((bucket) => (
                <span key={bucket.currency} className="block whitespace-nowrap">
                  {formatCurrency(bucket.totalHtCents, bucket.currency)}
                </span>
              ))
              : formatCurrency(0, DEFAULT_CURRENCY)}
          />
          <KeyFigure
            label="Taux d’acceptation"
            help={
              <InfoPopover size="sm" label="Aide : taux d’acceptation" title="Taux d’acceptation">
                Acceptés ÷ (envoyés + acceptés), hors archivés.
              </InfoPopover>
            }
            value={metrics.acceptanceRate !== null ? formatPercent(metrics.acceptanceRate) : null}
          />
          <KeyFigure
            label="Expirés ou expirant"
            note="sous 7 jours"
            value={metrics.expiringSoon}
            tone={metrics.expiringSoon > 0 ? "warning" : "default"}
          />
        </KeyFigureGrid>
      ) : null}

      {actionError ? <Alert variant="danger">{actionError}</Alert> : null}

      <RegisterCard flush aria-label="Liste des chiffrages" className={styles.panel}>
        <FilterRow>
          <FilterSearch
            value={searchValue}
            onChange={setSearchValue}
            placeholder={SEARCH_LABEL}
            isPending={isSearchPending}
          />
          <div className="flex items-center gap-2">
            <SortControl
              options={SORT_OPTIONS}
              value={sortState}
              onSortChange={setSort}
              onDirectionToggle={toggleSortDirection}
            />
            <NativeSelect
              size="sm"
              wrapperClassName="w-auto"
              aria-label="Période"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as DateRange)}
            >
              {DATE_RANGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </NativeSelect>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={isValidating}
              onClick={() => void mutate()}
              type="button"
              aria-label="Actualiser les données"
            >
              <RefreshCwIcon aria-hidden="true" className={isValidating ? "animate-spin motion-reduce:animate-none" : ""} />
            </Button>
            <InfoPopover size="sm" label="Aide : liste des chiffrages" title="Une ligne par affaire">
              Dernière version active de chaque affaire.
            </InfoPopover>
          </div>
          <EstimateStatusChips
            counts={statusCounts}
            selected={selectedStatuses}
            onChange={setSelectedStatuses}
          />
          <ResultCount
            filteredCount={filteredCount}
            totalCount={totalCount}
            totalInHeader={!isLoading && metrics.total > 0 && metrics.total === totalCount}
            label="chiffrages"
            activeFilterCount={filterCount}
            searchValue={searchValue}
            onClearAll={handleClearAll}
          />
        </FilterRow>

        {loadError ? (
          <Alert
            variant="danger"
            className="m-4"
            action={<Button variant="outline" size="sm" disabled={isValidating} onClick={() => void mutate()}>Réessayer</Button>}
          >
            {userErrorMessage(loadError, "Les chiffrages n’ont pas été lus.")}
          </Alert>
        ) : null}

        {isLoading ? (
          <LoadingState label="Chargement des chiffrages…" />
        ) : paginatedEstimates.length === 0 ? (
          loadError ? null : (
            <EmptyState
              variant="plain"
              title={filtered ? "Aucun chiffrage ne correspond" : "Aucun chiffrage"}
              action={filtered
                ? <Button variant="outline" onClick={handleClearAll}>Effacer les filtres</Button>
                : <Link className={buttonVariants({ variant: "outline" })} href="/dashboard/estimates/new">Nouveau chiffrage</Link>}
            />
          )
        ) : (
          <>
            <RegisterTableScroll label="Chiffrages" className="register-table-frame hidden md:block">
              <table className="register-table" data-register="synthese">
                <caption className="sr-only">Dernière version de chaque affaire</caption>
                <thead>
                  <tr>
                    <th scope="col">Affaire et titre du devis</th>
                    {showClientColumn ? <th data-fold-below="60" scope="col">Client</th> : null}
                    <th scope="col">Version</th>
                    <th scope="col">Statut</th>
                    {showDeviseColumn ? <th data-fold-below="60" scope="col">Devise</th> : null}
                    <th scope="col" data-figure>Total net HT</th>
                    <th scope="col" className={styles.date}>Mise à jour</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedEstimates.map((estimate) => {
                    const title = additionalTitle(estimate);
                    const expState = getExpirationState(estimate, new Date());
                    const currency = resolveEstimateCurrency(estimate);

                    return (
                      <tr
                        key={estimate.versionId}
                        className={styles.row}
                        data-expiration={expState ?? undefined}
                        data-estimate-version={estimate.versionId}
                        onClick={(event) => {
                          const target = event.target as HTMLElement;
                          if (!event.currentTarget.contains(target) || target.closest("a, button")) return;
                          router.push(`/dashboard/estimates/${estimate.versionId}`);
                        }}
                      >
                        <td className={styles.project}>
                          <Link
                            href={`/dashboard/estimates/${estimate.versionId}`}
                            className={styles.projectLink}
                            title={estimate.projectName}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {estimate.projectName}
                          </Link>
                          {title || estimate.projectClient ? (
                            <span className="flex min-w-0 gap-2 text-xs text-muted-foreground">
                              {title ? <OneLine>{title}</OneLine> : null}
                              {estimate.projectClient ? (
                                <span data-unfold-below="60" className="shrink-0">{title ? "· " : ""}{estimate.projectClient}</span>
                              ) : null}
                            </span>
                          ) : null}
                        </td>
                        {showClientColumn ? <td data-fold-below="60">{estimate.projectClient || "—"}</td> : null}
                        <td>V{estimate.versionNumber}</td>
                        <td>
                          <div className="flex flex-wrap items-center gap-1">
                            <EstimateStatusBadge status={estimate.status} size="sm" />
                            <ExpirationBadge state={expState} />
                          </div>
                        </td>
                        {showDeviseColumn ? <td data-fold-below="60">{currency}</td> : null}
                        <td data-figure>
                          {formatCurrency(estimate.totalHtCents, currency)}
                          {showDeviseColumn ? (
                            <span data-unfold-below="60" className="text-xs text-muted-foreground"> {currency}</span>
                          ) : null}
                        </td>
                        <td className={`${styles.date} typo-data`}>{formatDay(estimate.updatedAt)}</td>
                        <td>
                          <div className="flex items-center justify-end gap-1">
                            <EstimateRowLink estimate={estimate} />
                            <RowActionsMenu
                              name={estimate.projectName}
                              actions={[
                                {
                                  label: duplicatingId === estimate.versionId ? "Duplication…" : "Dupliquer",
                                  icon: <CopyIcon />,
                                  disabled: Boolean(duplicatingId),
                                  onSelect: () => runWithFeedback(() => handleDuplicate(estimate.versionId)),
                                },
                                {
                                  label: "Imprimer",
                                  icon: <PrinterIcon />,
                                  href: `/dashboard/estimates/${estimate.versionId}/print`,
                                },
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </RegisterTableScroll>

            <div className="divide-y divide-border-subtle md:hidden">
              {paginatedEstimates.map((estimate) => {
                const title = additionalTitle(estimate);
                const projectMeta = [estimate.projectReference?.trim(), estimate.projectClient?.trim()]
                  .find((value) => value && value !== estimate.projectName.trim() && value !== title);
                const mobileExpState = getExpirationState(estimate, new Date());
                const currency = resolveEstimateCurrency(estimate);

                return (
                  <div
                    key={estimate.versionId}
                    className={`${styles.row} px-4 py-4`}
                    data-expiration={mobileExpState ?? undefined}
                    onClick={(e) => {
                      const target = e.target as HTMLElement;
                      if (target.closest("a, button")) return;
                      router.push(`/dashboard/estimates/${estimate.versionId}`);
                    }}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/dashboard/estimates/${estimate.versionId}`}
                          className={styles.projectLink}
                          title={estimate.projectName}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {estimate.projectName}
                        </Link>
                        {projectMeta ? <p className="truncate text-xs text-muted-foreground">{projectMeta}</p> : null}
                        {title ? <p className="mt-1 truncate text-sm text-foreground-secondary">{title}</p> : null}
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <EstimateStatusBadge status={estimate.status} size="sm" />
                        <ExpirationBadge state={mobileExpState} />
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                        <span className="font-semibold whitespace-nowrap tabular-nums">
                          {formatCurrency(estimate.totalHtCents, currency)}
                        </span>
                        {showDeviseColumn ? <Badge size="sm">{currency}</Badge> : null}
                        <span className="typo-data">{formatDay(estimate.updatedAt)}</span>
                        <span className="text-muted-foreground">V{estimate.versionNumber}</span>
                      </div>
                      <EstimateRowLink estimate={estimate} />
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        <ListPagination
          label="Pagination des chiffrages"
          itemsLabel="Chiffrages"
          page={currentPage}
          totalPages={totalPages}
          total={filteredCount}
          pageSize={pageSize}
          pageSizes={PAGE_SIZE_OPTIONS}
          onPageChange={setCurrentPage}
          onPageSizeChange={handlePageSizeChange}
        />
      </RegisterCard>
    </div>
  );
}

/** The row's own action, as on the affaires: a draft is edited, a version that left the draft is read. */
function EstimateRowLink({ estimate }: Readonly<{ estimate: EstimateListItem }>) {
  const draft = estimate.status === "draft";
  const base = `/dashboard/estimates/${estimate.versionId}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href={draft ? `${base}/edit` : base}
            aria-label={`${draft ? "Éditer" : "Voir"} le chiffrage de l’affaire ${estimate.projectName}`}
            className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
          />
        }
      >
        {draft ? <SquarePenIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
      </TooltipTrigger>
      <TooltipContent>{draft ? "Éditer le chiffrage" : "Voir le chiffrage"}</TooltipContent>
    </Tooltip>
  );
}

function ExpirationBadge({ state }: Readonly<{ state: ExpirationState }>) {
  if (state === "expired") return <EstimateStatusBadge status="expired" size="sm" />;
  return state === "expiring_soon" ? <Badge variant="warning" size="sm">Expire bientôt</Badge> : null;
}
