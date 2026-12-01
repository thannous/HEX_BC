"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { usePathname, useSearchParams } from "next/navigation";
import { useActionFeedback, useFeedbackRouter as useRouter } from "@/components/navigation/NavigationFeedback";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";

import { duplicateEstimateVersion } from "@/lib/estimates/version-variant-client";
import { fetchEstimateList, type EstimateListItem } from "@/lib/estimates/version-list-client";
import { estimateListRefreshInterval } from "@/lib/estimates/list-refresh";
import type { EstimateStatus } from "@/lib/estimates/status";
import {
  formatCurrency,
  normalizeEstimateCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import { useTableFilter } from "@/components/TableFilterBar/useTableFilter";
import { FilterSearch } from "@/components/TableFilterBar/FilterSearch";
import { SortControl } from "@/components/TableFilterBar/SortControl";
import { ResultCount } from "@/components/TableFilterBar/ResultCount";
import { EstimateStatusChips } from "@/components/estimates/EstimateStatusChips";
import { ColumnHeaderHelp } from "@/components/estimates/components/ColumnHeaderHelp";
import type { SortOption } from "@/components/TableFilterBar/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";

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
  { key: "updatedAt", label: "Date MAJ", defaultDirection: "desc" },
  { key: "totalHtCents", label: "Montant HT", defaultDirection: "desc" },
  { key: "projectName", label: "Nom projet", defaultDirection: "asc" },
];

function statusLabel(status: EstimateStatus) {
  switch (status) {
    case "draft":
      return "Brouillon";
    case "sending":
      return "Envoi en cours";
    case "sent":
      return "Envoyé";
    case "accepted":
      return "Accepté";
    case "archived":
      return "Archivé";
    default:
      return status;
  }
}

function statusClass(status: EstimateStatus) {
  switch (status) {
    case "draft":
      return "status-badge status-draft";
    case "sending":
      return "status-badge status-sent";
    case "sent":
      return "status-badge status-sent";
    case "accepted":
      return "status-badge status-accepted";
    case "archived":
      return "status-badge status-archived";
    default:
      return "status-badge status-draft";
  }
}

function formatDate(dateStr: string | null) {
  if (!dateStr) return "-";
  const date = new Date(dateStr);
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function resolveEstimateCurrency(estimate: EstimateListItem): SupportedEstimateCurrency {
  const maybeCurrency = (estimate as EstimateListItem & { currency?: string | null })
    .currency;
  return normalizeEstimateCurrency(maybeCurrency) ?? DEFAULT_CURRENCY;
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
  const [dateRange, setDateRange] = useState<DateRange>("all");

  // Hydrate pageSize from URL or localStorage (avoid SSR mismatch)
  useEffect(() => {
    const urlSize = Number(searchParams.get("size"));
    if (PAGE_SIZE_OPTIONS.includes(urlSize as PageSizeOption)) {
      setPageSize(urlSize as PageSizeOption);
    } else {
      setPageSize(readStoredPageSize());
    }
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
      placeholder: "Rechercher par projet ou client...",
      fields: ["projectName", "projectClient"],
    },
    sortOptions: SORT_OPTIONS,
    defaultSort: { key: initialSort, direction: initialDir },
    initialSearchValue: initialQ,
  });

  const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize));

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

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

  const visibleColumnCount = 5 + (showClientColumn ? 1 : 0) + (showDeviseColumn ? 1 : 0);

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
  }, [searchValue, selectedStatuses, sortState, currentPage, pageSize, pathname, router, searchParams]);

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
        setActionError(
          error instanceof Error ? error.message : "Une erreur est survenue."
        );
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

  const goToPage = (page: number) => {
    setCurrentPage(Math.max(1, Math.min(totalPages, page)));
  };

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target as HTMLElement;
      document.querySelectorAll("details[open]").forEach((details) => {
        if (!details.contains(target)) {
          details.removeAttribute("open");
        }
      });
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, []);

  return (
    <div className="animate-fade-in">
      <div className="page-header flex items-start justify-between gap-6">
        <div>
          <h1 className="page-title">Chiffrages</h1>
          <p className="page-description">
            Suivez et préparez vos chiffrages par projet.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <details className="relative">
            <summary className={buttonVariants({ variant: "outline", size: "lg", className: "cursor-pointer list-none select-none gap-1.5" })}>
              Outils
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </summary>
            <div className="absolute right-0 top-full z-20 mt-2 flex flex-col gap-1 rounded-xl border border-[var(--slate-200)] bg-surface p-2 shadow-xl" style={{ minWidth: "240px" }}>
              <Link className="flex w-full flex-col items-start rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-[var(--slate-50)]" href="/dashboard/analytics">
                <span className="font-medium text-[var(--slate-800)]">Dashboard</span>
                <span className="text-[11px] text-[var(--slate-400)]">Vue analytique des chiffrages</span>
              </Link>
              <Link className="flex w-full flex-col items-start rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-[var(--slate-50)]" href="/dashboard/estimates/templates">
                <span className="font-medium text-[var(--slate-800)]">Templates</span>
                <span className="text-[11px] text-[var(--slate-400)]">Modèles de chiffrage complets</span>
              </Link>
              <Link className="flex w-full flex-col items-start rounded-lg px-3 py-2.5 text-left text-sm transition-colors hover:bg-[var(--slate-50)]" href="/dashboard/estimates/assemblies">
                <span className="font-medium text-[var(--slate-800)]">Ouvrages</span>
                <span className="text-[11px] text-[var(--slate-400)]">Groupes de lignes prédéfinis</span>
              </Link>
            </div>
          </details>
          <Link className={buttonVariants({ variant: "primary", size: "lg" })} href="/dashboard/estimates/new">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12h14" />
              <path d="M12 5v14" />
            </svg>
            Nouveau chiffrage
          </Link>
        </div>
      </div>

      {!isLoading && rawEstimates.length > 0 ? (
        <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="dashboard-card px-4 py-3">
            <p className="text-xs font-medium text-[var(--slate-500)]">Total devis</p>
            <p className="mt-1 text-xl font-bold text-[var(--slate-800)]">{metrics.total}</p>
          </div>
          <div className="dashboard-card px-4 py-3">
            <div className="text-xs font-medium text-[var(--slate-500)]">
              <ColumnHeaderHelp
                label="Total HT (hors archivés)"
                tooltip="Somme HT de tous les chiffrages non archivés, y compris les brouillons."
              />
            </div>
            {metrics.totalHtByCurrency.length > 0 ? (
              <div className="mt-1 space-y-0.5">
                {metrics.totalHtByCurrency.map((bucket) => (
                  <p
                    key={`kpi-total-ht-${bucket.currency}`}
                    className="font-mono text-lg font-bold leading-tight text-[var(--slate-800)]"
                  >
                    {formatCurrency(bucket.totalHtCents, bucket.currency)}
                  </p>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-xl font-bold text-[var(--slate-800)]">
                {formatCurrency(0, DEFAULT_CURRENCY)}
              </p>
            )}
          </div>
          <div className="dashboard-card px-4 py-3">
            <div className="text-xs font-medium text-[var(--slate-500)]">
              <ColumnHeaderHelp
                label="Taux d'acceptation"
                tooltip="Devis acceptés / (envoyés + acceptés). Brouillons et archivés exclus du calcul."
              />
            </div>
            <p className="mt-1 text-xl font-bold text-[var(--slate-800)]">
              {metrics.acceptanceRate !== null ? `${metrics.acceptanceRate}%` : "\u2014"}
            </p>
          </div>
          <div className="dashboard-card px-4 py-3">
            <div className="text-xs font-medium text-[var(--slate-500)]">
              <ColumnHeaderHelp
                label="Expirant bientôt"
                tooltip="Nombre de devis envoyés dont la date de validité expire dans les 7 prochains jours ou est déjà dépassée. Action : relancer le client ou prolonger la validité."
              />
            </div>
            <p className="mt-1 text-xl font-bold" style={{ color: metrics.expiringSoon > 0 ? "var(--orange-600, #ea580c)" : "var(--slate-800)" }}>
              {metrics.expiringSoon}
            </p>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <div className="alert alert-error mb-6">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="m15 9-6 6" />
            <path d="m9 9 6 6" />
          </svg>
          {actionError}
        </div>
      ) : null}

      <div className="dashboard-card overflow-hidden">
        <div className="flex flex-col gap-4 border-b border-[var(--slate-200)] px-6 py-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[var(--slate-800)]">
                Liste des chiffrages
              </h2>
              <div className="text-xs text-[var(--slate-500)]">
                <ColumnHeaderHelp
                  label="Dernière version active par projet"
                  tooltip="Seule la version la plus récente de chaque projet est affichée. Les anciennes versions sont accessibles depuis la page détail du chiffrage."
                />
              </div>
            </div>
            <Button
              variant="ghost"
              size="md"
              className="px-2"
              disabled={isValidating}
              onClick={() => void mutate()}
              type="button"
              title="Actualiser les données"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className={isValidating ? "animate-spin" : ""}
              >
                <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                <path d="M21 3v5h-5" />
              </svg>
            </Button>
          </div>

          <EstimateStatusChips
            counts={statusCounts}
            selected={selectedStatuses}
            onChange={setSelectedStatuses}
          />

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-1 items-center gap-3">
              <div className="w-full max-w-sm">
                <FilterSearch
                  value={searchValue}
                  onChange={setSearchValue}
                  placeholder="Rechercher par projet ou client..."
                  isPending={isSearchPending}
                />
              </div>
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
            </div>
            <ResultCount
              filteredCount={filteredCount}
              totalCount={totalCount}
              label="chiffrages"
              activeFilterCount={activeFilterCount + (selectedStatuses.length > 0 ? 1 : 0) + (dateRange !== "all" ? 1 : 0)}
              searchValue={searchValue}
              onClearAll={handleClearAll}
            />
          </div>
        </div>

        {loadError ? (
          <div className="alert alert-error m-4">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="12" cy="12" r="10" />
              <path d="m15 9-6 6" />
              <path d="m9 9 6 6" />
            </svg>
            {loadError.message}
          </div>
        ) : null}

        <div className="hidden md:block">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Projet / Titre</th>
                  {showClientColumn ? <th>Client</th> : null}
                  <th>Version</th>
                  <th>Statut</th>
                  {showDeviseColumn ? <th>Devise</th> : null}
                  <th className="text-right">Total HT vente</th>
                  <th>MAJ</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {paginatedEstimates.length === 0 ? (
                  <tr>
                    <td colSpan={visibleColumnCount} className="py-12 text-center">
                      {isLoading ? (
                        <div className="flex flex-col items-center gap-3">
                          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--slate-200)] border-t-[var(--brand-blue)]"></div>
                          <span className="text-[var(--slate-500)]">
                            Chargement...
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-3">
                          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--slate-100)]">
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              width="24"
                              height="24"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="var(--slate-400)"
                              strokeWidth="1.5"
                            >
                              <rect x="3" y="4" width="18" height="16" rx="2" />
                              <path d="M7 8h10" />
                              <path d="M7 12h4" />
                              <path d="M13 12h4" />
                              <path d="M7 16h4" />
                              <path d="M13 16h4" />
                            </svg>
                          </div>
                          <div>
                            <p className="font-medium text-[var(--slate-700)]">
                              Aucun chiffrage
                            </p>
                            <p className="mt-1 text-sm text-[var(--slate-500)]">
                              {searchValue || selectedStatuses.length > 0
                                ? "Aucun résultat pour ces filtres."
                                : "Créez votre premier chiffrage pour démarrer."}
                            </p>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                ) : (
                  paginatedEstimates.map((estimate, index) => {
                    const isDuplicating = duplicatingId === estimate.versionId;
                    const title = estimate.title?.trim() || estimate.projectName?.trim() || "—";
                    const expState = getExpirationState(estimate, new Date());
                    const currency = resolveEstimateCurrency(estimate);

                    return (
                      <tr
                        key={estimate.versionId}
                        className="animate-fade-in group cursor-pointer"
                        style={{
                          animationDelay: `${index * 0.03}s`,
                          ...(expState === "expired" ? { backgroundColor: "rgba(239, 68, 68, 0.05)" } : {}),
                          ...(expState === "expiring_soon" ? { backgroundColor: "rgba(249, 115, 22, 0.05)" } : {}),
                        }}
                        onClick={(e) => {
                          // Don't navigate if clicking on a button, link, or details element
                          const target = e.target as HTMLElement;
                          if (target.closest("a, button, details, summary")) return;
                          router.push(`/dashboard/estimates/${estimate.versionId}`);
                        }}
                      >
                        <td>
                          <div className="flex flex-col">
                            <Link
                              href={`/dashboard/estimates/${estimate.versionId}`}
                              className="font-semibold text-[var(--slate-800)] group-hover:text-[var(--brand-blue)] group-hover:underline"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {estimate.projectName}
                            </Link>
                            {title !== estimate.projectName ? (
                              <span className="text-xs text-[var(--slate-500)]">
                                {title}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        {showClientColumn ? (
                          <td className="text-[var(--slate-600)]">
                            {estimate.projectClient || "—"}
                          </td>
                        ) : null}
                        <td>
                          <Link
                            href={`/dashboard/estimates/${estimate.versionId}`}
                            className="inline-flex items-center rounded-md bg-[var(--slate-100)] px-2 py-1 font-mono text-xs font-medium text-[var(--slate-600)] transition-colors hover:bg-[var(--slate-200)] hover:underline"
                          >
                            V{estimate.versionNumber}
                          </Link>
                        </td>
                        <td>
                          <div className="flex items-center gap-1.5">
                            <span className={statusClass(estimate.status)}>
                              {statusLabel(estimate.status)}
                            </span>
                            {expState === "expired" ? (
                              <span className="inline-flex items-center rounded-full bg-error-light px-2 py-0.5 text-[10px] font-semibold text-danger">
                                Expiré
                              </span>
                            ) : expState === "expiring_soon" ? (
                              <span className="inline-flex items-center rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-700">
                                Expire bientôt
                              </span>
                            ) : null}
                          </div>
                        </td>
                        {showDeviseColumn ? (
                          <td className="font-mono text-xs font-semibold uppercase tracking-wide text-[var(--slate-600)]">
                            {currency}
                          </td>
                        ) : null}
                        <td className="text-right font-mono font-semibold text-[var(--slate-800)]">
                          {formatCurrency(estimate.totalHtCents, currency)}
                        </td>
                        <td className="text-sm text-[var(--slate-500)]">
                          {formatDate(estimate.updatedAt)}
                        </td>
                        <td>
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/dashboard/estimates/${estimate.versionId}`}
                              className={buttonVariants({ variant: "outline", size: "md" })}
                            >
                              Voir
                            </Link>
                            <Link
                              href={`/dashboard/estimates/${estimate.versionId}/edit`}
                              className={buttonVariants({ variant: "primary", size: "md" })}
                            >
                              Éditer
                            </Link>
                            <details className="relative">
                              <summary
                                className={buttonVariants({ variant: "ghost", size: "md", className: "cursor-pointer list-none select-none px-2" })}
                                aria-label="Plus d'actions"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <circle cx="12" cy="5" r="1" />
                                  <circle cx="12" cy="12" r="1" />
                                  <circle cx="12" cy="19" r="1" />
                                </svg>
                              </summary>
                              <div className="absolute right-0 bottom-full z-20 mb-1 flex flex-col gap-1 rounded-xl border border-[var(--slate-200)] bg-surface p-2 shadow-xl" style={{ minWidth: "140px" }}>
                                <Button
                                  variant="ghost"
                                  size="md"
                                  className="w-full justify-start"
                                  type="button"
                                  onClick={() => runWithFeedback(() => handleDuplicate(estimate.versionId))}
                                  disabled={Boolean(duplicatingId)}
                                >
                                  {isDuplicating ? (
                                    <>
                                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--slate-300)] border-t-[var(--slate-600)]"></span>
                                      Duplication...
                                    </>
                                  ) : (
                                    "Dupliquer"
                                  )}
                                </Button>
                                <Link
                                  href={`/dashboard/estimates/${estimate.versionId}/print`}
                                  className={buttonVariants({ variant: "ghost", size: "md", className: "w-full justify-start" })}
                                >
                                  Imprimer
                                </Link>
                              </div>
                            </details>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="md:hidden">
          {isLoading ? (
            <div className="flex flex-col items-center gap-3 py-12">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--slate-200)] border-t-[var(--brand-blue)]"></div>
              <span className="text-[var(--slate-500)]">Chargement...</span>
            </div>
          ) : paginatedEstimates.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12">
              <p className="font-medium text-[var(--slate-700)]">Aucun chiffrage</p>
              <p className="text-sm text-[var(--slate-500)]">
                {searchValue || selectedStatuses.length > 0
                  ? "Aucun résultat pour ces filtres."
                  : "Créez votre premier chiffrage pour démarrer."}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--slate-200)]">
              {paginatedEstimates.map((estimate) => {
                const title = estimate.title?.trim() || estimate.projectName?.trim() || "—";
                const projectMeta =
                  estimate.projectReference?.trim() ||
                  estimate.projectClient?.trim();
                const mobileExpState = getExpirationState(estimate, new Date());
                const currency = resolveEstimateCurrency(estimate);

                return (
                  <div
                    key={estimate.versionId}
                    className="px-4 py-4 cursor-pointer transition-colors hover:bg-[var(--slate-50)]"
                    style={{
                      ...(mobileExpState === "expired" ? { backgroundColor: "rgba(239, 68, 68, 0.05)" } : {}),
                      ...(mobileExpState === "expiring_soon" ? { backgroundColor: "rgba(249, 115, 22, 0.05)" } : {}),
                    }}
                    onClick={(e) => {
                      const target = e.target as HTMLElement;
                      if (target.closest("a, button")) return;
                      router.push(`/dashboard/estimates/${estimate.versionId}`);
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/dashboard/estimates/${estimate.versionId}`}
                          className="block truncate font-semibold text-[var(--slate-800)]"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {estimate.projectName}
                        </Link>
                        {projectMeta ? (
                          <p className="truncate text-xs text-[var(--slate-500)]">
                            {projectMeta}
                          </p>
                        ) : null}
                        <p className="mt-0.5 truncate text-sm text-[var(--slate-600)]">
                          {title}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className={statusClass(estimate.status)}>
                          {statusLabel(estimate.status)}
                        </span>
                        {mobileExpState === "expired" ? (
                          <span className="inline-flex items-center rounded-full bg-error-light px-2 py-0.5 text-[10px] font-semibold text-danger">
                            Expiré
                          </span>
                        ) : mobileExpState === "expiring_soon" ? (
                          <span className="inline-flex items-center rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-700">
                            Expire bientôt
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <div className="flex items-center gap-3 text-sm">
                        <span className="font-mono font-semibold text-[var(--slate-800)]">
                          {formatCurrency(estimate.totalHtCents, currency)}
                        </span>
                        {showDeviseColumn ? (
                          <>
                            <span className="rounded-full bg-[var(--slate-100)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--slate-600)]">
                              {currency}
                            </span>
                            <span className="text-[var(--slate-400)]">|</span>
                          </>
                        ) : null}
                        <span className="text-[var(--slate-500)]">
                          {formatDate(estimate.updatedAt)}
                        </span>
                        <span className="text-[var(--slate-400)]">|</span>
                        <span className="font-mono text-xs text-[var(--slate-500)]">
                          V{estimate.versionNumber}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Link
                          href={`/dashboard/estimates/${estimate.versionId}/edit`}
                          className={buttonVariants({ variant: "primary", size: "md" })}
                        >
                          Éditer
                        </Link>
                        <Link
                          href={`/dashboard/estimates/${estimate.versionId}`}
                          className={buttonVariants({ variant: "outline", size: "md" })}
                        >
                          Voir
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {filteredCount > PAGE_SIZE_OPTIONS[0] ? (
          <div className="flex items-center justify-between border-t border-[var(--slate-200)] px-6 py-4">
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="md"
                type="button"
                onClick={() => goToPage(1)}
                disabled={currentPage === 1}
                aria-label="Première page"
              >
                &laquo;
              </Button>
              <Button
                variant="outline"
                size="md"
                type="button"
                onClick={() => goToPage(currentPage - 1)}
                disabled={currentPage === 1}
                aria-label="Page précédente"
              >
                &lsaquo;
              </Button>
            </div>
            <div className="flex items-center gap-3">
              <label className="text-xs font-semibold text-[var(--slate-500)]" htmlFor="estimates-page-size">
                Par page
              </label>
              <NativeSelect
                id="estimates-page-size"
                size="sm"
                wrapperClassName="w-auto min-w-[88px]"
                value={pageSize}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (PAGE_SIZE_OPTIONS.includes(next as PageSizeOption)) {
                    handlePageSizeChange(next as PageSizeOption);
                  }
                }}
              >
                {PAGE_SIZE_OPTIONS.map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </NativeSelect>
              <span className="text-xs text-[var(--slate-500)]">
                Page {currentPage} / {totalPages}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="md"
                type="button"
                onClick={() => goToPage(currentPage + 1)}
                disabled={currentPage === totalPages}
                aria-label="Page suivante"
              >
                &rsaquo;
              </Button>
              <Button
                variant="outline"
                size="md"
                type="button"
                onClick={() => goToPage(totalPages)}
                disabled={currentPage === totalPages}
                aria-label="Dernière page"
              >
                &raquo;
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
