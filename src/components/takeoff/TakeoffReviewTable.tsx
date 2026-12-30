"use client";

import { Spinner } from "@/components/ui/spinner";
import { lineConfidence, type QuantityConfidenceLevel } from "@/lib/takeoff/quantity-review-policy";

import {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowDownIcon, ArrowUpIcon, FileTextIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { sharedRegisterValue } from "@/components/ui/register-columns";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { EditableCell } from "@/components/estimates/EditableCell";
import {
  useSpreadsheetNavigation,
  type SpreadsheetNavigationRow,
} from "@/hooks/useSpreadsheetNavigation";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import {
  DEFAULT_REVIEW_TABLE_FILTERS,
  TakeoffReviewFilters,
  type ReviewTableFilters,
  type SortDirection,
  type SortField,
} from "@/components/takeoff/review/TakeoffReviewFilters";
import {
  APPLY_GUARD_REASON_LABELS,
  DEFAULT_LOW_CONFIDENCE_THRESHOLD,
  type ApplyGuardBlockReason,
} from "@/lib/takeoff/guards";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { targetedReviewLines } from "@/lib/takeoff/targeted-review";
import { isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";
import { exclusionReasonText } from "@/lib/takeoff/comparison-selection";

import "./review/takeoff-review-register.css";
import "./review/takeoff-review-expert.css";

export type TakeoffReviewTableProps = {
  readOnly?: boolean;
  items: ReviewItem[];
  onUpdateItem: (itemId: string, field: string, value: unknown) => void;
  onExcludeItems: (itemIds: string[]) => void;
  onIncludeItems: (itemIds: string[]) => void;
  onOpenEvidencePanel?: (itemId: string) => void;
  /**
   * The apply guard's verdict and the tenant's threshold, computed once by the parent (reviewBlockReasons) and read by
   * « Avec anomalies » (D13, D18f); none: the default threshold, without the guard.
   */
  anomalyContext?: AnomalyContext;
};

/** A reason the apply guard blocks a line on, or what the apply button also refuses (zero quantity, no designation). */
export type AnomalyType =
  | ApplyGuardBlockReason
  | "zero_quantity"
  | "empty_designation";

const EDITABLE_COLUMNS = ["designation", "quantity", "unit"] as const;

export const ANOMALY_LABELS: Record<AnomalyType, string> = {
  low_confidence: "Confiance faible",
  missing_evidence: "Aucune preuve ni source",
  missing_source_page: APPLY_GUARD_REASON_LABELS.missing_source_page,
  rule_failed: APPLY_GUARD_REASON_LABELS.rule_failed,
  rules_stale: APPLY_GUARD_REASON_LABELS.rules_stale,
  zero_quantity: "Quantité nulle ou négative",
  empty_designation: "Désignation vide",
};

function compareConfidence(
  a: number | null,
  b: number | null,
  sortDirection: SortDirection
): number {
  // Always place missing confidence rows last, regardless of direction.
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;

  const cmp = a - b;
  return sortDirection === "asc" ? cmp : -cmp;
}

function getCategory(item: ReviewItem): string | null {
  return typeof item.metadata.category === "string" ? item.metadata.category : null;
}

/** What the apply guard blocks each line on, by line id; a line it lets through has no entry. */
export type ReviewBlockReasons = ReadonlyMap<string, readonly ApplyGuardBlockReason[]>;

/**
 * The guard of the targeted review (targeted-review.ts), at the tenant's threshold and the job's level: the lines and
 * reasons the application stops on, a cross-line failure whose partners are all left out excepted (D13).
 */
export function reviewBlockReasons(items: readonly ReviewItem[], threshold: number, level: string | null): ReviewBlockReasons {
  const { guard } = targetedReviewLines(items, threshold, level);
  return new Map(guard.blocked_items.map((blocked) => [blocked.item_id, blocked.reasons]));
}

/** What a screen knows of the job when it reads a line's anomalies. */
export type AnomalyContext = {
  /** The apply guard's verdict on the job's lines (reviewBlockReasons); none: the screen does not read the guard. */
  blocked?: ReviewBlockReasons;
  /** The tenant's low confidence threshold; none: the default one. */
  threshold?: number;
};

/** A screen that reads neither the guard nor the tenant's threshold; one object, so that memoized filters keep it. */
const NO_ANOMALY_CONTEXT: AnomalyContext = {};

/**
 * A line's anomalies, one definition for every screen (D18f, decision D13), the union of:
 * - every reason the apply guard blocks the line on (`blocked`, its verdict at the tenant's threshold and the job's
 *   level: a low or missing confidence on level C, a missing proof or page, a failed rule, rules to compute again);
 * - a confidence under the tenant's low threshold (`threshold`), on every level, verified or not;
 * - a missing proof;
 * - what the apply button also refuses: a zero quantity, an empty designation.
 * A union, so « Avec anomalies » lists more lines than the guard blocks, never fewer. A screen that passes neither the
 * guard's verdict nor the tenant's threshold reads the rest at the default threshold.
 */
export function detectAnomalies(item: ReviewItem, context: AnomalyContext = {}): AnomalyType[] {
  const anomalies = new Set<AnomalyType>(context.blocked?.get(item.id) ?? []);
  const threshold = context.threshold ?? DEFAULT_LOW_CONFIDENCE_THRESHOLD;
  if (item.confidence !== null && item.confidence < threshold) {
    anomalies.add("low_confidence");
  }
  if (!item.evidence) {
    anomalies.add("missing_evidence");
  }
  if (item.quantity <= 0) {
    anomalies.add("zero_quantity");
  }
  if (!item.designation.trim()) {
    anomalies.add("empty_designation");
  }
  return [...anomalies];
}

function matchesFilters(item: ReviewItem, filters: ReviewTableFilters, anomalyContext: AnomalyContext): boolean {
  const query = filters.search.trim().toLowerCase();
  if (query && !item.designation.toLowerCase().includes(query)) return false;

  if (filters.inclusion === "included" && item.is_excluded) return false;
  if (filters.inclusion === "awaiting" && !takeoffArrivalReview(item)) return false;
  if (filters.inclusion === "excluded" && (!item.is_excluded || takeoffArrivalReview(item))) return false;

  if (filters.verification === "verified" && !item.is_verified) return false;
  if (filters.verification === "unverified" && item.is_verified) return false;

  if (filters.category !== "all" && getCategory(item) !== filters.category) return false;
  if (filters.page !== "all" && item.source_page !== Number(filters.page)) return false;
  if (
    filters.table !== "all" &&
    item.metadata.table_index !== Number(filters.table)
  ) {
    return false;
  }

  if (filters.anomaly !== "all") {
    const hasAnomalies = detectAnomalies(item, anomalyContext).length > 0;
    if (filters.anomaly === "with_anomalies" && !hasAnomalies) return false;
    if (filters.anomaly === "without_anomalies" && hasAnomalies) return false;
  }

  // The filter selects what the badge shows (TI-749): the line's level, a line without a score apart.
  if (filters.confidence === "all") return true;
  if (filters.confidence === "missing") return item.confidence === null;
  return item.confidence !== null && lineConfidence(item).level === filters.confidence;
}

const CONFIDENCE_SIGN: Record<QuantityConfidenceLevel, StateSignKind> = { high: "validated", medium: "proposed", low: "blocking" };

/** A line's confidence as its sign and its word: the shape tells the levels apart without their colour. */
function ConfidenceState({ confidence, level }: { confidence: number | null; level: QuantityConfidenceLevel }) {
  return <span className="review-state">
    <StateSign kind={CONFIDENCE_SIGN[level]} />
    {({ high: "Élevée", medium: "Moyenne", low: "Faible" } as const)[level]}
    {confidence === null ? " - non évaluée" : ""}
  </span>;
}

function ClickableConfidenceBadge({
  confidence,
  hasEvidence,
  level,
  onClick,
}: {
  confidence: number | null;
  hasEvidence: boolean;
  level: QuantityConfidenceLevel;
  onClick?: () => void;
}) {
  const label = `Confiance ${{ high: "élevée", medium: "moyenne", low: "faible" }[level]}, ${hasEvidence ? "preuve disponible" : "aucune preuve"} - ouvrir la preuve`;

  return (
    <button
      type="button"
      className="review-row-button"
      onClick={onClick}
      aria-label={label}
    >
      <span aria-hidden="true" className="inline-flex items-center gap-2">
        <ConfidenceState confidence={confidence} level={level} />
        <FileTextIcon
          className={`size-3.5 ${hasEvidence ? "text-foreground" : "text-subtle-foreground"}`}
        />
      </span>
    </button>
  );
}

/** Anomaly count with an accessible, clickable detail list (was a title tooltip only). */
function AnomalyDetails({
  anomalies,
  designation,
}: {
  anomalies: AnomalyType[];
  designation: string;
}) {
  if (anomalies.length === 0) return null;
  const countLabel = `${anomalies.length} anomalie${anomalies.length > 1 ? "s" : ""}`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`${countLabel} pour ${designation || "cette ligne"} : voir le détail`}
            className="review-state typo-data rounded-tag hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
        }
      >
        <StateSign kind="proposed" />
        <span aria-hidden="true">{anomalies.length}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <PopoverTitle className="text-sm">{countLabel}</PopoverTitle>
        <ul className="list-disc space-y-1 pl-4 text-sm text-foreground-secondary">
          {anomalies.map((anomaly) => (
            <li key={anomaly}>{ANOMALY_LABELS[anomaly]}</li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function CategoryTag({ category }: { category: string | null }) {
  if (!category) {
    return (
      <span className="text-xs text-muted-foreground">
        <span aria-hidden="true">-</span>
        <span className="sr-only">Sans catégorie</span>
      </span>
    );
  }
  return <Badge variant="neutral" size="sm">{category}</Badge>;
}

function SourceReference({
  sourceFileName,
  sourcePage,
  fileAbove = false,
}: {
  sourceFileName: string | null;
  sourcePage: number | null;
  /** The file is said once above the table, for every line: the cell keeps the page. */
  fileAbove?: boolean;
}) {
  if (!sourceFileName && sourcePage === null) {
    return (
      <span className="text-xs text-muted-foreground">
        <span aria-hidden="true">-</span>
        <span className="sr-only">{fileAbove ? "Page non localisée" : "Source non localisée"}</span>
      </span>
    );
  }
  return (
    <span className="typo-data flex min-w-0 items-baseline gap-1 text-muted-foreground">
      {sourceFileName ? <OneLine className="max-w-[10rem]">{sourceFileName}</OneLine> : null}
      {sourcePage !== null && <span className="shrink-0">p. {sourcePage}</span>}
    </span>
  );
}

/** What every line says alike, for a column that would repeat it on each row: undefined when the lines differ. */
type SharedFacts = {
  category: string | null | undefined;
  file: string | null | undefined;
  page: number | null | undefined;
};

/**
 * The facts « Catégorie » and « Source » would repeat, read from the lines themselves. A column whose every cell is
 * empty or says the same thing is not shown and what it repeated is said once above the table; a file name shared by
 * every line leaves the source cells their page alone.
 */
function readSharedFacts(items: readonly ReviewItem[]): SharedFacts {
  const file = sharedRegisterValue(items.map((item) => item.source_file_name));
  return {
    category: sharedRegisterValue(items.map(getCategory)),
    file,
    page: file === undefined ? undefined : sharedRegisterValue(items.map((item) => item.source_page)),
  };
}

/** The head line of the table: what every line shares, said once. */
function sharedFactsLine(shared: SharedFacts) {
  const facts: string[] = [];
  const page = shared.page === undefined || shared.page === null ? null : `p. ${shared.page}`;
  if (shared.file) facts.push(`Source : ${shared.file}${page ? ` - ${page}` : ""}`);
  else if (shared.file === null && page) facts.push(`Source : ${page}`);
  if (shared.category) facts.push(`Catégorie : ${shared.category}`);
  return facts.join(" - ");
}

function SortableHeader({
  field,
  label,
  sortField,
  sortDirection,
  onSort,
  figure = false,
}: {
  field: SortField;
  label: string;
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
  /** A column of figures: its title lines up at the end, over the figures. */
  figure?: boolean;
}) {
  const isActive = sortField === field;
  return (
    <th
      data-figure={figure ? "" : undefined}
      aria-sort={isActive ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        className="inline-flex items-center gap-1 rounded-tag uppercase hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        onClick={() => onSort(field)}
      >
        {label}
        {isActive ? (
          sortDirection === "asc" ? (
            <ArrowUpIcon aria-hidden="true" className="size-3.5" />
          ) : (
            <ArrowDownIcon aria-hidden="true" className="size-3.5" />
          )
        ) : null}
      </button>
    </th>
  );
}

export default function TakeoffReviewTable({
  items,
  readOnly = false,
  onUpdateItem,
  onExcludeItems,
  onIncludeItems,
  onOpenEvidencePanel,
  anomalyContext = NO_ANOMALY_CONTEXT,
}: TakeoffReviewTableProps) {
  const [filters, setFilters] = useState<ReviewTableFilters>(DEFAULT_REVIEW_TABLE_FILTERS);
  const [sortField, setSortField] = useState<SortField>("confidence");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const updateFilters = useCallback((patch: Partial<ReviewTableFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const allCategories = useMemo(() => {
    const cats = new Set<string>();
    for (const item of items) {
      const cat = getCategory(item);
      if (cat) cats.add(cat);
    }
    return Array.from(cats).sort();
  }, [items]);

  const shared = useMemo(() => readSharedFacts(items), [items]);
  const showCategory = shared.category === undefined;
  const showSource = shared.page === undefined;
  const sharedLine = sharedFactsLine(shared);

  const allPages = useMemo(() => {
    const pages = new Set<number>();
    for (const item of items) {
      if (item.source_page !== null) pages.add(item.source_page);
    }
    return Array.from(pages).sort((a, b) => a - b);
  }, [items]);

  const allTableIndices = useMemo(() => {
    const indices = new Set<number>();
    for (const item of items) {
      const ti = item.metadata.table_index;
      if (typeof ti === "number") indices.add(ti);
    }
    return Array.from(indices).sort((a, b) => a - b);
  }, [items]);

  const filteredItems = useMemo(() => {
    const result = items.filter((item) => matchesFilters(item, filters, anomalyContext));
    return result.sort((a, b) => {
      if (sortField === "confidence") {
        return compareConfidence(a.confidence, b.confidence, sortDirection);
      }
      let cmp = 0;
      if (sortField === "designation") {
        cmp = a.designation.localeCompare(b.designation, "fr");
      } else if (sortField === "quantity") {
        cmp = a.quantity - b.quantity;
      } else if (sortField === "category") {
        cmp = (getCategory(a) ?? "").localeCompare(getCategory(b) ?? "", "fr");
      }
      return sortDirection === "asc" ? cmp : -cmp;
    });
  }, [items, filters, anomalyContext, sortField, sortDirection]);

  const navigationRows: SpreadsheetNavigationRow[] = useMemo(
    () =>
      filteredItems.map((item) => ({
        rowId: item.id,
        columnKeys: [...EDITABLE_COLUMNS],
      })),
    [filteredItems]
  );

  const navigation = useSpreadsheetNavigation({
    rows: navigationRows,
    disabled: false,
  });

  const toggleSelection = useCallback((itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    const filteredIds = new Set(filteredItems.map((i) => i.id));
    const allSelected = filteredItems.every((i) => selectedIds.has(i.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of filteredIds) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, [filteredItems, selectedIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleExcludeSelected = useCallback(() => {
    const ids = Array.from(selectedIds).filter((id) => {
      const item = items.find((i) => i.id === id);
      return item && !item.is_excluded;
    });
    if (ids.length === 0) return;
    onExcludeItems(ids);
    clearSelection();
  }, [selectedIds, items, onExcludeItems, clearSelection]);

  const handleIncludeSelected = useCallback(() => {
    const ids = Array.from(selectedIds).filter((id) => {
      const item = items.find((i) => i.id === id);
      return item && item.is_excluded;
    });
    if (ids.length === 0) return;
    onIncludeItems(ids);
    clearSelection();
  }, [selectedIds, items, onIncludeItems, clearSelection]);

  const handleSortChange = useCallback(
    (field: SortField) => {
      if (field === sortField) {
        setSortDirection((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortField(field);
        setSortDirection("asc");
      }
    },
    [sortField]
  );

  const handleSortFieldSelect = useCallback(
    (field: SortField) => {
      if (field === sortField) return;
      setSortField(field);
      setSortDirection("asc");
    },
    [sortField]
  );

  const selectedCount = selectedIds.size;
  const filteredSelectedCount = filteredItems.filter((i) =>
    selectedIds.has(i.id)
  ).length;

  // ---- Keyboard shortcuts for row actions
  // Read on the way down (capture), before the focused cell takes a printable key as its direct entry: E, V and P
  // on a cell that is not being edited act on its row and never type into it (TI-664 L5c). A cell being edited
  // (its input has focus) keeps every letter; a digit still starts the direct entry of the quantity.
  const containerRef = useRef<HTMLDivElement>(null);
  const handleKeyDownCapture = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== "e" && key !== "v" && key !== "p") return;
      if (readOnly && key !== "p") return;
      // Without a proof panel, P is a letter like any other.
      if (key === "p" && !onOpenEvidencePanel) return;
      const target = e.target as HTMLElement;
      if (!target.matches?.("[data-cell-id]")) return;

      const rowId = target.getAttribute("data-cell-row-id");
      const activeItem = rowId ? items.find((i) => i.id === rowId) : undefined;
      if (!activeItem) return;

      e.preventDefault();
      e.stopPropagation();
      if (key === "e") {
        if (activeItem.is_excluded) {
          onIncludeItems([activeItem.id]);
        } else {
          onExcludeItems([activeItem.id]);
        }
      } else if (key === "v") {
        onUpdateItem(activeItem.id, "is_verified", !activeItem.is_verified);
      } else {
        onOpenEvidencePanel?.(activeItem.id);
      }
    },
    [items, onIncludeItems, onExcludeItems, onUpdateItem, onOpenEvidencePanel, readOnly]
  );

  const sortHeaderProps = { sortField, sortDirection, onSort: handleSortChange };

  return (
    // Row shortcuts (E/V/P) are read before the focused grid cell's direct entry.
    <div className="grid gap-4" ref={containerRef} onKeyDownCapture={handleKeyDownCapture}>
      <TakeoffReviewFilters
        filters={filters}
        onFiltersChange={updateFilters}
        categories={allCategories}
        pages={allPages}
        tableIndices={allTableIndices}
        sortField={sortField}
        sortDirection={sortDirection}
        onSortFieldChange={handleSortFieldSelect}
        onToggleSortDirection={() => setSortDirection((d) => (d === "asc" ? "desc" : "asc"))}
        filteredCount={filteredItems.length}
        totalCount={items.length}
      />

      <section className="review-card" data-flush="">
        {sharedLine || (!readOnly && selectedCount > 0) ? <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {sharedLine ? <p className="typo-data min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{sharedLine}</p> : <span />}
          {!readOnly && selectedCount > 0 && (
            <div className="review-actions">
              <span className="text-sm font-medium text-foreground">
                {filteredSelectedCount} sélectionné{filteredSelectedCount > 1 ? "s" : ""}
              </span>
              <Button variant="outline" size="sm" onClick={handleExcludeSelected}>
                Exclure
              </Button>
              <Button variant="outline" size="sm" onClick={handleIncludeSelected}>
                Inclure
              </Button>
              <Button variant="link" size="sm" onClick={clearSelection}>
                Tout désélectionner
              </Button>
            </div>
          )}
        </div> : null}

      <div
        className="review-table-scroll"
        role="region"
        aria-label="Lignes du métré"
        tabIndex={0}
      >
        <table role="grid" className="register-table" data-register="synthese">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={
                    filteredItems.length > 0 &&
                    filteredItems.every((i) => selectedIds.has(i.id))
                  }
                  onChange={toggleSelectAll}
                  aria-label="Tout sélectionner"
                  disabled={readOnly}
                />
              </th>
              <SortableHeader field="designation" label="Désignation" {...sortHeaderProps} />
              <SortableHeader field="quantity" label="Quantité" figure {...sortHeaderProps} />
              <th>Unité</th>
              <SortableHeader field="confidence" label="Confiance" {...sortHeaderProps} />
              <th>Alertes</th>
              {showCategory ? <SortableHeader field="category" label="Catégorie" {...sortHeaderProps} /> : null}
              {showSource ? <th>{shared.file === undefined ? "Source" : "Page"}</th> : null}
              <th>Statut</th>
              <th data-sticky="end"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {filteredItems.length === 0 ? (
              <tr>
                <td colSpan={8 + Number(showCategory) + Number(showSource)} className="text-center text-sm text-muted-foreground">
                  Aucune ligne pour ces filtres.
                </td>
              </tr>
            ) : (
              filteredItems.map((item) => {
                const anomalies = detectAnomalies(item, anomalyContext);
                const isExcluded = item.is_excluded;
                // TI-682 D11: an hypothesis a plan cannot show arrives excluded; typing its quantity here still leads to
                // the targeted review, where it is entered with what it rests on (TI-686 D12), which includes it.
                const quantityToEnter = isUndecidedHypothesis(item)
                  && (item.rule_results ?? []).some((result) => result.rule === "non_observable" && result.status === "fail");
                // The row's state is said in its « Statut » cell, not by a tinted row: whether the line is included, then
                // whether it is verified (a line can be both excluded and verified), then a failed save beside them,
                // which hides neither.
                // A line nobody decided yet waits for its inclusion: « Exclu » is said of the lines someone set aside.
                const arrival = takeoffArrivalReview(item);
                const inclusion: StateSignKind = arrival ? "proposed" : isExcluded ? "manual" : item.is_verified ? "validated" : "proposed";

                return (
                  <tr
                    key={item.id}
                    className={isExcluded && !arrival ? "text-muted-foreground" : undefined}
                    data-selected={selectedIds.has(item.id) ? "" : undefined}
                  >
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(item.id)}
                        disabled={readOnly}
                        onChange={() => toggleSelection(item.id)}
                        aria-label={`Sélectionner ${item.designation}`}
                      />
                    </td>

                    {/* Editable cells: the inner element is the grid cell. */}
                    <td role="presentation" className="review-cell-label">
                      <div className="flex min-w-0 items-center gap-1">
                      <EditableCell
                        cell={{ rowId: item.id, columnKey: "designation" }}
                        navigation={navigation}
                        value={item.designation}
                        onChange={(val) =>
                          onUpdateItem(item.id, "designation", val)
                        }
                        onCommit={(val) =>
                          onUpdateItem(item.id, "designation", val)
                        }
                        readOnly={readOnly || isExcluded}
                        placeholder="Désignation…"
                        ariaLabel="Désignation"
                        className="editable-cell min-w-0 flex-1"
                        inputClassName="review-cell-input"
                      />
                      {item._saving && (
                        <Spinner aria-label="Enregistrement en cours" className="ml-1 inline-block size-3 text-info" />
                      )}
                      </div>
                    </td>

                    <td role="presentation" data-figure="">
                      <EditableCell
                        cell={{ rowId: item.id, columnKey: "quantity" }}
                        navigation={navigation}
                        value={item.quantity}
                        formatDisplayValue={(value) => String(value ?? "").replace(".", ",")}
                        onChange={(val) => {
                          const num = parseFloat(val);
                          if (Number.isFinite(num)) {
                            onUpdateItem(item.id, "quantity", num);
                          }
                        }}
                        onCommit={(val: string) => {
                          const num = parseFloat(val);
                          if (Number.isFinite(num) && num > 0) {
                            onUpdateItem(item.id, "quantity", num);
                          }
                        }}
                        readOnly={readOnly || (isExcluded && !quantityToEnter)}
                        type="number"
                        step="0.001"
                        min="0.001"
                        ariaLabel="Quantité"
                        className="editable-cell"
                        inputClassName="review-cell-input"
                      />
                    </td>

                    <td role="presentation">
                      <EditableCell
                        cell={{ rowId: item.id, columnKey: "unit" }}
                        navigation={navigation}
                        value={item.unit}
                        onChange={(val) =>
                          onUpdateItem(item.id, "unit", val)
                        }
                        onCommit={(val) =>
                          onUpdateItem(item.id, "unit", val)
                        }
                        readOnly={readOnly || isExcluded}
                        placeholder="Unité"
                        ariaLabel="Unité"
                        className="editable-cell"
                        inputClassName="review-cell-input"
                      />
                    </td>

                    <td>
                      {onOpenEvidencePanel ? (
                        <ClickableConfidenceBadge
                          confidence={item.confidence}
                          level={lineConfidence(item).level}
                          hasEvidence={!!item.evidence}
                          onClick={() => onOpenEvidencePanel(item.id)}
                        />
                      ) : (
                        <ConfidenceState confidence={item.confidence} level={lineConfidence(item).level} />
                      )}
                    </td>

                    <td>
                      <AnomalyDetails anomalies={anomalies} designation={item.designation} />
                    </td>

                    {showCategory ? (
                      <td>
                        <CategoryTag category={getCategory(item)} />
                      </td>
                    ) : null}

                    {showSource ? (
                      <td>
                        <SourceReference
                          sourceFileName={shared.file === undefined ? item.source_file_name : null}
                          sourcePage={item.source_page}
                          fileAbove={shared.file !== undefined}
                        />
                      </td>
                    ) : null}

                    <td>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="review-state">
                          <StateSign kind={inclusion} />
                          {arrival ? "À inclure" : isExcluded ? "Exclu" : "Inclus"}
                          {item.is_verified ? <span>- Vérifié</span> : null}
                        </span>
                        {item._error ? (
                          <span className="review-state text-danger">
                            <StateSign kind="blocking" />
                            Erreur d&apos;enregistrement
                          </span>
                        ) : null}
                        {isExcluded && item.exclusion_reason ? (
                          <OneLine className="max-w-[14rem] text-xs text-muted-foreground">
                            {arrival ? arrival.reason : `Motif : ${exclusionReasonText(item.exclusion_reason)}`}
                          </OneLine>
                        ) : null}
                      </span>
                    </td>

                    {/* Kept in view at the end when the long columns make the table scroll. */}
                    <td data-sticky="end">
                      {!readOnly && (isExcluded ? (
                        <Button
                          variant="link"
                          size="xs"
                          aria-label={`Inclure ${item.designation || "cette ligne"}`}
                          onClick={() => onIncludeItems([item.id])}
                        >
                          Inclure
                        </Button>
                      ) : (
                        <Button
                          variant="link"
                          size="xs"
                          aria-label={`Exclure ${item.designation || "cette ligne"}`}
                          onClick={() => onExcludeItems([item.id])}
                        >
                          Exclure
                        </Button>
                      ))}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {readOnly ? null : (
        <p className="typo-meta">
          Raccourcis : <kbd className="typo-data rounded-tag border border-border px-1">E</kbd> exclure/inclure,{" "}
          <kbd className="typo-data rounded-tag border border-border px-1">V</kbd> vérifier,{" "}
          <kbd className="typo-data rounded-tag border border-border px-1">P</kbd> preuve
        </p>
      )}
      </section>
    </div>
  );
}
