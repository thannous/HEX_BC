"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";

import { useUiMode } from "@/hooks/useUiMode";
import { allows } from "@/lib/auth/role-policy";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { useIsHydrated } from "@/hooks/useIsHydrated";
import { useIsMobileViewport } from "@/hooks/useIsTablet";
import { PageHeader } from "@/components/layout/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { LoadingState } from "@/components/layout/loading-state";
import { useToast } from "@/components/feedback/toast-provider";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { Chip } from "@/components/ui/chips";
import { RegisterCard } from "@/components/ui/register-card";
import { ListPagination } from "@/components/catalogue/ListPagination";
import { toggleAffaireFavoriteAction } from "@/app/dashboard/affaires/_actions/favorites";
import { fetchAffaireManagerQueueSummaryAction } from "@/app/dashboard/affaires/_actions/manager-queue";
import { FilterRow, FilterRowEnd } from "@/components/TableFilterBar/FilterRow";
import { FilterSearch } from "@/components/TableFilterBar/FilterSearch";
import { SortControl } from "@/components/TableFilterBar/SortControl";
import { EstimateStatusChips } from "@/components/estimates/EstimateStatusChips";
import styles from "./AffairesList.module.css";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import { AffairesCardList } from "./AffairesCardList";
import { AffairesDenseTable } from "./AffairesDenseTable";
import { useBulkArchiveAffaires } from "./useBulkArchiveAffaires";
import { useBulkDeleteAffaires } from "./useBulkDeleteAffaires";
import type {
  AffaireManagerQueueFilter,
  AffairePageDataResult,
  AffairePageSize,
  AffaireSort,
  AffaireSortDirection,
  AffaireStatus,
} from "./types";
import type { SortOption, SortState } from "@/components/TableFilterBar/types";
import { AFFAIRE_PAGE_SIZE_OPTIONS } from "@/lib/affaires/list-page-sizes";
import { AFFAIRE_SEARCH_MAX_LENGTH, normalizeAffaireSearch } from "@/lib/affaires/list-search";
import type { EstimateStatus } from "@/lib/estimates/status";
import { ArchiveIcon, PlusIcon, StarIcon, TrashIcon } from "lucide-react";

const PAGE_SIZE_OPTIONS: readonly AffairePageSize[] =
  AFFAIRE_PAGE_SIZE_OPTIONS;
const DEFAULT_PAGE_SIZE: AffairePageSize = 20;
const PAGE_SIZE_STORAGE_KEY = "affaires-page-size";
const MANAGER_QUEUE_FETCH_TIMEOUT_MS = 8_000;
export const AFFAIRE_SEARCH_DEBOUNCE_MS = 250;

const SORT_OPTIONS: SortOption[] = [
  { key: "updatedAt", label: "Mise à jour", defaultDirection: "desc" },
  { key: "name", label: "Nom", defaultDirection: "asc" },
  { key: "totalHtCents", label: "Montant", defaultDirection: "desc" },
];

function readStoredPageSize(): AffairePageSize {
  try {
    const stored = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    if (PAGE_SIZE_OPTIONS.includes(stored as AffairePageSize))
      return stored as AffairePageSize;
  } catch {
    /* ignore */
  }
  return DEFAULT_PAGE_SIZE;
}

function writeStoredPageSize(size: AffairePageSize) {
  try {
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size));
  } catch {
    /* ignore */
  }
}

function isDraftSelectable(
  item: AffairePageDataResult["list"]["items"][number]
) {
  return !item.hasCurrentVersion || item.currentStatus === "draft";
}

type Props = {
  initialData: AffairePageDataResult;
  initialQ: string;
  initialStatuses: AffaireStatus[];
  initialFavoritesOnly: boolean;
  initialManager: AffaireManagerQueueFilter;
  initialCursor: string | null;
  initialSize: AffairePageSize;
  initialSort: AffaireSort;
  initialDir: AffaireSortDirection;
};

type ManagerQueueSummaryState =
  | "idle"
  | "loading"
  | "ready"
  | "error"
  | "unavailable";

export function AffairesPageClient({
  initialData,
  initialQ,
  initialStatuses,
  initialFavoritesOnly,
  initialManager,
  initialCursor,
  initialSize,
  initialSort,
  initialDir,
}: Readonly<Props>) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isExpert } = useUiMode();
  const session = useOptionalUserContext();
  const canCreate = !session?.profile || allows(session.profile, "create");
  const canDelete = !session?.profile || allows(session.profile, "remove");
  const isHydrated = useIsHydrated();
  const isMobileViewport = useIsMobileViewport();
  const toast = useToast();
  const [isFiltering, startFiltering] = useTransition();

  const [searchValue, setSearchValue] = useState(initialQ);
  const [debouncedSearch, setDebouncedSearch] = useState(initialQ);
  const [lastResultSearch, setLastResultSearch] = useState(initialQ);
  const requestedSearches = useRef<string[]>([]);
  const searchTerm = normalizeAffaireSearch(searchValue) ?? "";
  const isSearchPending = searchTerm !== debouncedSearch || debouncedSearch !== initialQ || lastResultSearch !== initialQ || isFiltering;
  const listPending = !isHydrated || isSearchPending;

  const [selectedStatuses, setSelectedStatuses] =
    useState<AffaireStatus[]>(initialStatuses);
  const [favoritesOnly, setFavoritesOnly] = useState(initialFavoritesOnly);
  const [managerFilter, setManagerFilter] =
    useState<AffaireManagerQueueFilter>(initialManager);
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);

  const [pageSize, setPageSize] = useState<AffairePageSize>(initialSize);
  const [cursorStack, setCursorStack] = useState<string[]>(
    initialCursor ? [] : []
  );
  const [currentCursor, setCurrentCursor] = useState<string | null>(
    initialCursor
  );

  const [sortState, setSortState] = useState<SortState>({
    key: initialSort,
    direction: initialDir,
  });
  const [favoriteOverrides, setFavoriteOverrides] = useState<
    Record<string, boolean>
  >({});
  const [favoritePendingIds, setFavoritePendingIds] = useState<string[]>([]);
  const [managerQueueSummary, setManagerQueueSummary] = useState(
    initialData.managerQueue ?? null
  );
  const [managerQueueSummaryState, setManagerQueueSummaryState] =
    useState<ManagerQueueSummaryState>(
      initialData.managerQueue ? "ready" : "idle"
    );

  // Use server-passed data directly (page.tsx refetches on navigation)
  const data = useMemo<AffairePageDataResult>(
    () => ({
      ...initialData,
      list: {
        ...initialData.list,
        items: initialData.list.items.map((item) => ({
          ...item,
          isFavorite: favoriteOverrides[item.projectId] ?? item.isFavorite,
        })),
      },
    }),
    [favoriteOverrides, initialData]
  );

  useEffect(() => {
    if (!isExpert) {
      setManagerQueueSummary(initialData.managerQueue ?? null);
      setManagerQueueSummaryState(initialData.managerQueue ? "ready" : "idle");
      return;
    }

    if (initialData.managerQueue) {
      setManagerQueueSummary(initialData.managerQueue);
      setManagerQueueSummaryState("ready");
      return;
    }

    if (initialData.counters.filteredCount > 200) {
      setManagerQueueSummary(null);
      setManagerQueueSummaryState("unavailable");
      return;
    }

    let cancelled = false;
    setManagerQueueSummary(null);
    setManagerQueueSummaryState("loading");
    const timeoutId = window.setTimeout(() => {
      if (cancelled) {
        return;
      }

      setManagerQueueSummary(null);
      setManagerQueueSummaryState("error");
    }, MANAGER_QUEUE_FETCH_TIMEOUT_MS);

    fetchAffaireManagerQueueSummaryAction({
      q: initialQ,
      status: initialStatuses,
      favorites: initialFavoritesOnly,
    })
      .then((summary) => {
        if (cancelled) {
          return;
        }

        window.clearTimeout(timeoutId);
        setManagerQueueSummary(summary);
        setManagerQueueSummaryState("ready");
      })
      .catch(() => {
        if (cancelled) {
          return;
        }

        window.clearTimeout(timeoutId);
        setManagerQueueSummary(null);
        setManagerQueueSummaryState("error");
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [
    initialData.counters.filteredCount,
    initialData.managerQueue,
    initialFavoritesOnly,
    initialQ,
    initialStatuses,
    isExpert,
  ]);

  useEffect(() => {
    setFavoriteOverrides((current) => {
      const serverFavorites = new Map(
        initialData.list.items.map((item) => [item.projectId, item.isFavorite])
      );

      let changed = false;
      const next = { ...current };

      Object.entries(current).forEach(([projectId, override]) => {
        if (favoritePendingIds.includes(projectId)) {
          return;
        }

        const serverValue = serverFavorites.get(projectId);
        if (serverValue === undefined || serverValue === override) {
          delete next[projectId];
          changed = true;
        }
      });

      return changed ? next : current;
    });
  }, [favoritePendingIds, initialData]);

  useEffect(() => {
    const urlSize = Number(searchParams.get("size"));
    if (PAGE_SIZE_OPTIONS.includes(urlSize as AffairePageSize)) {
      setPageSize(urlSize as AffairePageSize);
    } else {
      setPageSize(readStoredPageSize());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (searchTerm === debouncedSearch) return;

    const timeoutId = window.setTimeout(() => {
      setDebouncedSearch(searchTerm);
    }, AFFAIRE_SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timeoutId);
  }, [debouncedSearch, searchTerm]);

  const prevSearchRef = useRef(debouncedSearch);
  const prevStatusRef = useRef(selectedStatuses);
  const prevFavoritesRef = useRef(favoritesOnly);
  const prevManagerRef = useRef(managerFilter);
  const prevSortRef = useRef(sortState);
  const prevSizeRef = useRef(pageSize);
  const prevCursorRef = useRef(currentCursor);

  useEffect(() => {
    if (lastResultSearch === initialQ) return;
    setLastResultSearch(initialQ);
    const index = requestedSearches.current.indexOf(initialQ);
    if (index >= 0) {
      // An earlier response may arrive while the user is already typing the next search.
      requestedSearches.current.splice(0, index + 1);
      if (initialQ !== debouncedSearch) prevSearchRef.current = initialQ;
      return;
    }
    // A link or browser navigation brought a different result set into this same component.
    requestedSearches.current = [];
    prevSearchRef.current = initialQ;
    prevCursorRef.current = initialCursor;
    setCurrentCursor(initialCursor);
    setCursorStack([]);
    setSearchValue(initialQ);
    setDebouncedSearch(initialQ);
    setSelectedProjectIds([]);
  }, [debouncedSearch, initialCursor, initialQ, lastResultSearch]);

  useEffect(() => {
    if (lastResultSearch !== initialQ) return;
    const searchChanged = prevSearchRef.current !== debouncedSearch;
    const statusChanged = prevStatusRef.current !== selectedStatuses;
    const favoritesChanged = prevFavoritesRef.current !== favoritesOnly;
    const managerChanged = prevManagerRef.current !== managerFilter;
    const sortChanged = prevSortRef.current !== sortState;
    const sizeChanged = prevSizeRef.current !== pageSize;
    const cursorChanged = prevCursorRef.current !== currentCursor;

    prevSearchRef.current = debouncedSearch;
    prevStatusRef.current = selectedStatuses;
    prevFavoritesRef.current = favoritesOnly;
    prevManagerRef.current = managerFilter;
    prevSortRef.current = sortState;
    prevSizeRef.current = pageSize;
    prevCursorRef.current = currentCursor;

    if (
      !searchChanged &&
      !statusChanged &&
      !favoritesChanged &&
      !managerChanged &&
      !sortChanged &&
      !sizeChanged &&
      !cursorChanged
    ) {
      return;
    }

    setSelectedProjectIds([]);

    if (
      searchChanged ||
      statusChanged ||
      favoritesChanged ||
      managerChanged ||
      sortChanged ||
      sizeChanged
    ) {
      setCursorStack([]);
      setCurrentCursor(null);
    }

    const params = new URLSearchParams();
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (selectedStatuses.length > 0)
      params.set("status", selectedStatuses.join(","));
    if (favoritesOnly) params.set("favorites", "1");
    if (managerFilter !== "all") params.set("manager", managerFilter);
    if (sortState?.key && sortState.key !== "updatedAt")
      params.set("sort", sortState.key);
    if (sortState && sortState.direction !== "desc")
      params.set("dir", sortState.direction);
    if (pageSize !== DEFAULT_PAGE_SIZE) params.set("size", String(pageSize));

    const effectiveCursor =
      searchChanged ||
      statusChanged ||
      favoritesChanged ||
      managerChanged ||
      sortChanged ||
      sizeChanged
        ? null
        : currentCursor;
    if (effectiveCursor) params.set("cursor", effectiveCursor);

    const qs = params.toString();
    const currentQs = searchParams.toString();
    const lastRequest = requestedSearches.current.at(-1);
    const replacesPendingSearch = searchChanged && lastRequest !== undefined && lastRequest !== debouncedSearch;
    if (qs === currentQs && !replacesPendingSearch) return;

    const newPath = qs ? `${pathname}?${qs}` : pathname;
    if (searchChanged && lastRequest !== debouncedSearch) requestedSearches.current.push(debouncedSearch);
    startFiltering(() => router.replace(newPath, { scroll: false }));
  }, [
    debouncedSearch,
    initialQ,
    lastResultSearch,
    selectedStatuses,
    favoritesOnly,
    managerFilter,
    sortState,
    pageSize,
    currentCursor,
    pathname,
    router,
    searchParams,
    startFiltering,
  ]);

  const handleStatusChange = useCallback((statuses: EstimateStatus[]) => {
    setSelectedStatuses(statuses as AffaireStatus[]);
  }, []);

  const handlePageSizeChange = useCallback(
    (size: AffairePageSize) => {
      setPageSize(size);
      writeStoredPageSize(size);
      setCursorStack([]);
      setCurrentCursor(null);
    },
    []
  );

  const handleNextPage = useCallback(() => {
    if (!data.list.nextCursor) return;
    setCursorStack((prev) => [
      ...prev,
      ...(currentCursor ? [currentCursor] : [""]),
    ]);
    setCurrentCursor(data.list.nextCursor);
  }, [data.list.nextCursor, currentCursor]);

  const handlePrevPage = useCallback(() => {
    setCursorStack((prev) => {
      const next = [...prev];
      const prevCursor = next.pop();
      setCurrentCursor(prevCursor === "" ? null : prevCursor ?? null);
      return next;
    });
  }, []);

  const handleClearAll = useCallback(() => {
    setSearchValue("");
    setSelectedStatuses([]);
    setFavoritesOnly(false);
    setManagerFilter("all");
    setCursorStack([]);
    setCurrentCursor(null);
  }, []);

  const handleToggleFavoritesOnly = useCallback(() => {
    setFavoritesOnly((current) => !current);
  }, []);

  const handleManagerFilterChange = useCallback(
    (nextFilter: AffaireManagerQueueFilter) => {
      setManagerFilter(nextFilter);
      setCursorStack([]);
      setCurrentCursor(null);
    },
    []
  );

  const handleSortChange = useCallback(
    (key: string, direction?: "asc" | "desc") => {
      setSortState({ key, direction: direction ?? "desc" });
    },
    []
  );

  const handleSortToggle = useCallback(() => {
    setSortState((prev) =>
      prev
        ? { ...prev, direction: prev.direction === "asc" ? "desc" : "asc" }
        : { key: "updatedAt", direction: "desc" }
    );
  }, []);

  const handleToggleFavorite = useCallback(
    async (projectId: string, nextIsFavorite: boolean) => {
      if (favoritePendingIds.includes(projectId)) {
        return;
      }

      setFavoritePendingIds((current) => [...current, projectId]);
      setFavoriteOverrides((current) => ({
        ...current,
        [projectId]: nextIsFavorite,
      }));

      try {
        await toggleAffaireFavoriteAction({
          projectId,
          isFavorite: nextIsFavorite,
        });
        router.refresh();
      } catch (error) {
        setFavoriteOverrides((current) => {
          const next = { ...current };
          delete next[projectId];
          return next;
        });
        toast.error({
          title: "Favori non enregistré",
          description: userErrorMessage(error, "Impossible de mettre à jour le favori."),
        });
      } finally {
        setFavoritePendingIds((current) =>
          current.filter((pendingId) => pendingId !== projectId)
        );
      }
    },
    [favoritePendingIds, router, toast]
  );

  const handleToggleProjectSelection = useCallback((projectId: string) => {
    setSelectedProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((selectedId) => selectedId !== projectId)
        : [...current, projectId]
    );
  }, []);

  const visibleDraftIds = useMemo(
    () =>
      data.list.items
        .filter(isDraftSelectable)
        .map((item) => item.projectId),
    [data.list.items]
  );
  const visibleDraftIdSet = useMemo(
    () => new Set(visibleDraftIds),
    [visibleDraftIds]
  );
  const selectedProjectIdSet = useMemo(
    () => new Set(selectedProjectIds),
    [selectedProjectIds]
  );
  const allVisibleDraftsSelected =
    visibleDraftIds.length > 0 &&
    visibleDraftIds.every((projectId) => selectedProjectIdSet.has(projectId));

  const handleToggleAllVisibleDrafts = useCallback(() => {
    setSelectedProjectIds((current) => {
      const currentSet = new Set(current);
      if (
        visibleDraftIds.length > 0 &&
        visibleDraftIds.every((projectId) => currentSet.has(projectId))
      ) {
        return current.filter((projectId) => !visibleDraftIdSet.has(projectId));
      }
      return [...new Set([...current, ...visibleDraftIds])];
    });
  }, [visibleDraftIds, visibleDraftIdSet]);

  const handleBulkCompleted = useCallback((completedIds: string[]) => {
    const completed = new Set(completedIds);
    setSelectedProjectIds((current) => current.filter((projectId) => !completed.has(projectId)));
    router.refresh();
  }, [router]);
  const bulkArchive = useBulkArchiveAffaires({ onCompleted: handleBulkCompleted });
  const bulkDelete = useBulkDeleteAffaires({ onCompleted: handleBulkCompleted });

  const filtered = searchValue.length > 0 || selectedStatuses.length > 0 || favoritesOnly || managerFilter !== "all";
  const { totalCount, filteredCount } = data.counters;
  const count = filteredCount === totalCount ? String(totalCount) : `${filteredCount} sur ${totalCount}`;
  const countNoun = totalCount > 1 ? "affaires" : "affaire";

  // The follow-ups take a line only when there is one to do, when a filter on them is on, or when some could not be read.
  const followUps = managerQueueSummary?.counts;
  const showManagerQueue = isExpert && (managerFilter !== "all" ||
    managerQueueSummaryState === "error" || managerQueueSummaryState === "unavailable" ||
    (managerQueueSummary?.incompleteCount ?? 0) > 0 ||
    (followUps ? followUps.followUp + followUps.reservations + followUps.revalidation > 0 : false));

  const hasPrevPage = cursorStack.length > 0;
  const hasNextPage = data.list.hasNextPage;
  const emptyVariant = data.counters.totalCount === 0 ? "no-data" : "filtered";

  const selectedCount = selectedProjectIds.length;
  const selectionLabel = `${selectedCount} affaire${selectedCount > 1 ? "s" : ""} sélectionnée${selectedCount > 1 ? "s" : ""}`;
  const hasSelection = selectedCount > 0;
  // The table selects every draft shown from its header, the cards from a button of the filter row.
  const selectDraftsRef = useRef<HTMLElement>(null);
  const hadSelectionRef = useRef(hasSelection);
  // The bulk actions leave with the selection: the focus they held goes to the control that starts a new one.
  useEffect(() => {
    const cleared = hadSelectionRef.current && !hasSelection;
    hadSelectionRef.current = hasSelection;
    if (!cleared || (document.activeElement && document.activeElement !== document.body)) return;
    selectDraftsRef.current?.focus();
  }, [hasSelection]);

  return (
    <div className="animate-fade-in">
      <AffaireConfirmDialog {...bulkArchive.modalProps} />
      <AffaireConfirmDialog {...bulkDelete.modalProps} />
      <PageHeader
        title="Affaires"
        context={emptyVariant === "no-data" ? undefined : <>{count}<span className="sr-only"> {countNoun}</span></>}
        actions={!canCreate || emptyVariant === "no-data" ? undefined : (
          <Link href="/dashboard/affaires/new" className={buttonVariants({ variant: "primary" })}>
            <PlusIcon aria-hidden="true" />
            Nouvelle affaire
          </Link>
        )}
      />

      {/* The table is the list's look from 768 px, its secondary columns folding with its width; a phone reads the same
          affaires as cards. Both render until hydration, the CSS showing the one that fits, so the server's HTML is
          already right. */}
      <RegisterCard flush data-rows="roomy" className={styles.register} aria-label="Liste des affaires" aria-busy={isSearchPending}>
        <FilterRow label="Filtres des affaires">
          <FilterSearch
            value={searchValue}
            onChange={setSearchValue}
            placeholder="Rechercher par nom, référence ou client…"
            maxLength={AFFAIRE_SEARCH_MAX_LENGTH}
            isPending={isSearchPending}
          />
          <SortControl
            options={SORT_OPTIONS}
            value={sortState}
            onSortChange={handleSortChange}
            onDirectionToggle={handleSortToggle}
          />
          <EstimateStatusChips
            counts={data.counters.statusCounts as Record<EstimateStatus, number>}
            selected={selectedStatuses as EstimateStatus[]}
            onChange={handleStatusChange}
          />
          <Chip variant="filter" onClick={handleToggleFavoritesOnly} disabled={!isHydrated} aria-pressed={favoritesOnly}>
            <StarIcon className="size-3.5" fill={favoritesOnly ? "currentColor" : "none"} aria-hidden="true" />
            Favoris
          </Chip>
          {isHydrated && isMobileViewport && visibleDraftIds.length > 0 ? (
            <Button ref={(element) => { selectDraftsRef.current = element; }} variant="link" size="sm" className="px-0" disabled={listPending} onClick={handleToggleAllVisibleDrafts}>
              {allVisibleDraftsSelected ? "Désélectionner" : "Sélectionner"} les brouillons affichés ({visibleDraftIds.length})
            </Button>
          ) : null}
          {/* The head shows the count, narrowed or not: the row only announces it, and offers the way back. While the
              list is refreshed, the loading state stands in its place and is the one announced. */}
          {isSearchPending ? (
            <LoadingState label="Actualisation des affaires…" className="ms-auto justify-start py-0" />
          ) : (
            <FilterRowEnd count={`${count} ${countNoun}`} announcedOnly onClear={filtered ? handleClearAll : undefined} />
          )}
        </FilterRow>

        {/* Kept mounted so the selection count is announced when the toolbar appears. */}
        <span className="sr-only" aria-live="polite">
          {hasSelection ? selectionLabel : ""}
        </span>
        {hasSelection ? (
          <div
            className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-secondary px-6 py-2"
            role="toolbar"
            aria-label="Actions groupées sur les brouillons"
          >
            <span className="mr-auto text-sm font-medium text-foreground-secondary">
              {selectionLabel}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setSelectedProjectIds([])}>
              Tout désélectionner
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<ArchiveIcon aria-hidden="true" />}
              disabled={listPending}
              onClick={() => bulkArchive.requestArchive(selectedProjectIds)}
            >
              Archiver
            </Button>
            {canDelete && <Button
              variant="danger"
              size="sm"
              leftIcon={<TrashIcon aria-hidden="true" />}
              disabled={listPending}
              onClick={() => bulkDelete.requestDelete(selectedProjectIds)}
            >
              Supprimer
            </Button>}
          </div>
        ) : null}

        {!isHydrated || !isMobileViewport ? (
          <div className={isHydrated ? undefined : "hidden md:block"}>
            <AffairesDenseTable
              items={data.list.items}
              emptyVariant={emptyVariant}
              createHref="/dashboard/affaires/new"
              onToggleFavorite={handleToggleFavorite}
              favoritePendingIds={favoritePendingIds}
              selectedProjectIds={selectedProjectIdSet}
              listPending={listPending}
              onToggleProjectSelection={handleToggleProjectSelection}
              draftSelection={visibleDraftIds.length > 0 ? {
                ref: selectDraftsRef,
                state: allVisibleDraftsSelected ? "all" : hasSelection ? "some" : "none",
                onToggle: handleToggleAllVisibleDrafts,
              } : undefined}
              expert={isExpert}
              managerQueue={
                showManagerQueue
                  ? {
                      filter: managerFilter,
                      onFilterChange: handleManagerFilterChange,
                      summary: managerQueueSummary,
                      state: managerQueueSummaryState,
                    }
                  : undefined
              }
            />
          </div>
        ) : null}
        {!isHydrated || isMobileViewport ? (
          <div className={isHydrated ? undefined : "md:hidden"}>
            <AffairesCardList
              items={data.list.items}
              emptyVariant={emptyVariant}
              createHref="/dashboard/affaires/new"
              onToggleFavorite={handleToggleFavorite}
              favoritePendingIds={favoritePendingIds}
              selectedProjectIds={selectedProjectIdSet}
              listPending={listPending}
              onToggleProjectSelection={handleToggleProjectSelection}
            />
          </div>
        ) : null}

        <ListPagination
          label="Pagination des affaires"
          itemsLabel="Affaires"
          pageSize={pageSize}
          pageSizes={PAGE_SIZE_OPTIONS}
          onPageSizeChange={handlePageSizeChange}
          hasPrevious={hasPrevPage}
          hasNext={hasNextPage}
          pending={isFiltering}
          onPrevious={handlePrevPage}
          onNext={handleNextPage}
        />
      </RegisterCard>
    </div>
  );
}
