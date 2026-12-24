"use client";

import { useMemo, useState, type ReactNode } from "react";

import type {
  TakeoffDiffChangedEntry,
  TakeoffDiffEntry,
  TakeoffDiffField,
  TakeoffDiffUnchangedEntry,
  TakeoffJobCompareResponse,
  TakeoffJobItem,
} from "@/lib/takeoff/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { StackedBar } from "@/components/ui/stacked-bar";
import { StateSign } from "@/components/ui/state-sign";

import "./review/takeoff-review-register.css";
import "./review/takeoff-review-expert.css";
import { plural } from "@/lib/text/plural";

type TakeoffDiffViewProps = {
  compare: TakeoffJobCompareResponse;
  /**
   * A comparison read only (a reading of the affaire's list, lot 4): no selection and no apply, this note in their place
   * (where to act instead).
   */
  readOnlyNote?: ReactNode;
  onApplySelection?: (selectedBaseItemIds: string[]) => void | Promise<void>;
  isApplyingSelection?: boolean;
  applySelectionError?: string | null;
};

type DiffMode = "inline" | "side-by-side";
type DiffFilter = "all" | "added" | "removed" | "changed" | "unchanged";

type UnifiedDiffEntry = {
  key: string;
  changeType: DiffEntryChangeType;
  baseItem: TakeoffJobItem | null;
  otherItem: TakeoffJobItem | null;
  delta: TakeoffDiffField[];
  matchScore: number | null;
  matchStrategy: string | null;
};

type DiffEntryChangeType = TakeoffDiffEntry["change_type"];

const FILTER_OPTIONS: Array<{ value: DiffFilter; label: string }> = [
  { value: "all", label: "Tous" },
  { value: "added", label: "Ajoutés" },
  { value: "removed", label: "Supprimés" },
  { value: "changed", label: "Modifiés" },
  { value: "unchanged", label: "Inchangés" },
];

const MODES: Array<{ value: DiffMode; label: string }> = [
  { value: "inline", label: "Vue unifiée" },
  { value: "side-by-side", label: "Côte à côte" },
];

const CHANGE_TYPE_LABELS: Record<DiffEntryChangeType, string> = {
  added: "Ajout",
  removed: "Suppression",
  changed: "Modification",
  unchanged: "Inchangé",
};

// A change is a category, not a state to act on: a kit tag of its hue.
const CHANGE_TYPE_BADGE: Record<DiffEntryChangeType, "success" | "danger" | "warning" | "neutral"> = {
  added: "success",
  removed: "danger",
  changed: "warning",
  unchanged: "neutral",
};

const NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });

function formatMatchScore(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatTextValue(value: string | number | null) {
  if (value === null) return "—";
  if (typeof value === "number") {
    return Number.isFinite(value) ? NUMBER.format(value) : "—";
  }
  return value;
}

function formatItemTitle(item: TakeoffJobItem | null) {
  if (!item) return "—";
  const designation = item.designation.trim();
  return designation.length > 0 ? designation : "(sans désignation)";
}

function formatQuantity(item: TakeoffJobItem | null) {
  if (!item) return "—";
  const quantity = Number.isFinite(item.quantity) ? NUMBER.format(item.quantity) : "—";
  const unit = item.unit?.trim() ?? "";
  return unit ? `${quantity} ${unit}` : quantity;
}

function formatPage(item: TakeoffJobItem | null) {
  return item?.source_page ? `p. ${item.source_page}` : "—";
}

function isSelectableEntry(entry: UnifiedDiffEntry) {
  if (!entry.baseItem) return false;
  return (
    entry.changeType === "removed" ||
    entry.changeType === "changed" ||
    entry.changeType === "unchanged"
  );
}

function toUnifiedEntries(compare: TakeoffJobCompareResponse): UnifiedDiffEntry[] {
  const added = compare.added.map((entry) => ({
    key: entry.key,
    changeType: entry.change_type,
    baseItem: null,
    otherItem: entry.other_item,
    delta: [],
    matchScore: null,
    matchStrategy: null,
  }));

  const removed = compare.removed.map((entry) => ({
    key: entry.key,
    changeType: entry.change_type,
    baseItem: entry.base_item,
    otherItem: null,
    delta: [],
    matchScore: null,
    matchStrategy: null,
  }));

  const changed = compare.changed.map((entry: TakeoffDiffChangedEntry) => ({
    key: entry.key,
    changeType: entry.change_type,
    baseItem: entry.base_item,
    otherItem: entry.other_item,
    delta: entry.delta,
    matchScore: entry.match_score,
    matchStrategy: entry.match_strategy,
  }));

  const unchanged = compare.unchanged.map((entry: TakeoffDiffUnchangedEntry) => ({
    key: entry.key,
    changeType: entry.change_type,
    baseItem: entry.base_item,
    otherItem: entry.other_item,
    delta: [],
    matchScore: entry.match_score,
    matchStrategy: entry.match_strategy,
  }));

  return [...changed, ...added, ...removed, ...unchanged];
}

/** How the two readings were paired, in the estimator's words. */
const MATCH_STRATEGY_LABELS: Record<string, string> = {
  designation_fuzzy: "par désignation",
  designation_plus_page_fuzzy: "par désignation et page",
};

/** The fields a modified line changed, one side's values only: under that side's designation. */
function ChangedFields({ delta, side }: { delta: TakeoffDiffField[]; side: "before" | "after" }) {
  if (delta.length === 0) return null;
  return (
    <dl className="review-diff-fields">
      {delta.map((field) => (
        <div key={field.field}>
          <dt>{field.label}</dt>
          <dd>{formatTextValue(side === "before" ? field.before_value : field.after_value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Every change of a modified line, one field per line: « Page source : 3 → 4 », wrapped, never cut. */
function ChangeList({ delta }: { delta: TakeoffDiffField[] }) {
  if (delta.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="review-diff-changes" aria-label="Champs modifiés">
      {delta.map((field) => (
        <li key={field.field}>
          <span className="text-muted-foreground">{field.label} :</span>{" "}
          {formatTextValue(field.before_value)} → {formatTextValue(field.after_value)}
        </li>
      ))}
    </ul>
  );
}

function DiffRow({
  entry,
  mode,
  selected,
  readOnly,
  onSelectionChange,
}: {
  entry: UnifiedDiffEntry;
  mode: DiffMode;
  selected: boolean;
  readOnly: boolean;
  onSelectionChange: (selected: boolean) => void;
}) {
  const selectable = isSelectableEntry(entry);
  const title = formatItemTitle(entry.baseItem ?? entry.otherItem);
  const strategy = entry.matchStrategy ? MATCH_STRATEGY_LABELS[entry.matchStrategy] ?? entry.matchStrategy : null;

  return (
    <tr data-multiline={entry.delta.length > 0 ? "" : undefined}>
      {readOnly ? null : (
        <td>
          {selectable ? (
            <input
              type="checkbox"
              checked={selected}
              aria-label={`Sélectionner ${title}`}
              onChange={(event) => onSelectionChange(event.target.checked)}
            />
          ) : null}
        </td>
      )}
      <td>
        <Badge variant={CHANGE_TYPE_BADGE[entry.changeType]} size="sm">
          {CHANGE_TYPE_LABELS[entry.changeType]}
        </Badge>
      </td>
      {mode === "inline" ? (
        <>
          <th scope="row" className="review-cell-label"><span className="review-diff-text">{title}</span></th>
          <td data-figure="">{formatQuantity(entry.baseItem ?? entry.otherItem)}</td>
          <td className="typo-data text-muted-foreground">{formatPage(entry.baseItem ?? entry.otherItem)}</td>
          <td className="review-diff-wrap"><ChangeList delta={entry.delta} /></td>
        </>
      ) : (
        <>
          <th scope="row" className="review-cell-label">
            <span className="review-diff-text">{formatItemTitle(entry.baseItem)}</span>
            {entry.baseItem ? <ChangedFields delta={entry.delta} side="before" /> : null}
          </th>
          <td data-figure="">{formatQuantity(entry.baseItem)}</td>
          <td className="review-cell-label">
            <span className="review-diff-text">{formatItemTitle(entry.otherItem)}</span>
            {entry.otherItem ? <ChangedFields delta={entry.delta} side="after" /> : null}
          </td>
          <td data-figure="">{formatQuantity(entry.otherItem)}</td>
        </>
      )}
      <td data-figure="">
        {formatMatchScore(entry.matchScore)}
        {/* How the readings were paired: a word of the row, in the meta style. */}
        {strategy ? <span className="typo-meta block">{strategy}</span> : null}
      </td>
    </tr>
  );
}

export default function TakeoffDiffView({
  compare,
  readOnlyNote,
  onApplySelection,
  isApplyingSelection = false,
  applySelectionError = null,
}: TakeoffDiffViewProps) {
  const [filter, setFilter] = useState<DiffFilter>("all");
  const [mode, setMode] = useState<DiffMode>("inline");
  const readOnly = Boolean(readOnlyNote);

  const entries = useMemo(() => toUnifiedEntries(compare), [compare]);

  const selectableIds = useMemo(
    () =>
      entries
        .filter((entry) => isSelectableEntry(entry))
        .map((entry) => entry.baseItem?.id)
        .filter((value): value is string => Boolean(value)),
    [entries]
  );

  // What the takeoff counts today: applying the selection as it arrives includes no line that is left out.
  const [selectedIds, setSelectedIds] = useState(() => new Set(entries.flatMap(({ baseItem }) => (baseItem && !baseItem.is_excluded ? [baseItem.id] : []))));

  const filteredEntries = useMemo(() => {
    if (filter === "all") return entries;
    return entries.filter((entry) => entry.changeType === filter);
  }, [entries, filter]);

  const visibleSelectableIds = useMemo(
    () =>
      filteredEntries
        .filter((entry) => isSelectableEntry(entry))
        .map((entry) => entry.baseItem?.id)
        .filter((value): value is string => Boolean(value)),
    [filteredEntries]
  );

  const selectedVisibleCount = visibleSelectableIds.filter((id) => selectedIds.has(id)).length;
  const allVisibleSelected =
    visibleSelectableIds.length > 0 && selectedVisibleCount === visibleSelectableIds.length;

  function toggleItemSelection(itemId: string, nextSelected: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (nextSelected) {
        next.add(itemId);
      } else {
        next.delete(itemId);
      }
      return next;
    });
  }

  function toggleVisibleSelection(nextSelected: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      visibleSelectableIds.forEach((itemId) => {
        if (nextSelected) {
          next.add(itemId);
        } else {
          next.delete(itemId);
        }
      });
      return next;
    });
  }

  const selectedIdsArray = useMemo(
    () => Array.from(selectedIds).filter((id) => selectableIds.includes(id)),
    [selectedIds, selectableIds]
  );

  const { summary } = compare;
  const parts = [
    { label: "Modifications", value: summary.changed, tone: "warning" as const },
    { label: "Ajouts", value: summary.added, tone: "success" as const },
    { label: "Suppressions", value: summary.removed, tone: "danger" as const },
    { label: "Inchangés", value: summary.unchanged, tone: "soft" as const },
  ];

  return (
    <div className="grid gap-4">
      <section className="review-card" aria-labelledby="takeoff-diff-summary-title">
        <div className="review-card-heading">
          <h2 id="takeoff-diff-summary-title">Résumé des changements</h2>
          <span className="review-card-fact">
            <span className="typo-data text-foreground">{summary.total_base}</span> lignes actuelles ·{" "}
            <span className="typo-data text-foreground">{summary.total_other}</span> comparées
          </span>
        </div>
        <StackedBar label="Répartition des changements" segments={parts} />
        <ul className="review-facts-line" aria-label="Changements">
          {parts.map((part) => (
            <li key={part.label}>
              <span className="typo-data">{part.value}</span>
              {part.label}
            </li>
          ))}
        </ul>
      </section>

      <section className="review-card" data-flush="" aria-label="Lignes comparées">
        <div className="review-field-row items-center">
          <div className="flex items-center gap-2">
            <label className="text-sm text-muted-foreground" htmlFor="takeoff-diff-filter">
              Filtre
            </label>
            <NativeSelect
              id="takeoff-diff-filter"
              size="sm"
              wrapperClassName="w-auto"
              value={filter}
              onChange={(event) => setFilter(event.target.value as DiffFilter)}
            >
              {FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div role="group" aria-label="Présentation" className="journey-view-switch">
            {MODES.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={mode === option.value}
                onClick={() => setMode(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>

          {readOnly ? null : (
            <div className="review-actions sm:ml-auto">
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={(event) => toggleVisibleSelection(event.target.checked)}
                  disabled={visibleSelectableIds.length === 0}
                />
                Tout sélectionner (visible)
              </label>
              <span className="typo-data text-muted-foreground">
                {plural(selectedIdsArray.length, "ligne sélectionnée", "lignes sélectionnées")}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void onApplySelection?.(selectedIdsArray);
                }}
                disabled={!onApplySelection || isApplyingSelection || selectableIds.length === 0}
              >
                {isApplyingSelection ? "Application…" : "Appliquer la sélection"}
              </Button>
            </div>
          )}
        </div>

        {readOnlyNote ? <div className="review-note">{readOnlyNote}</div> : null}

        {applySelectionError ? (
          <p role="alert" className="review-state text-sm">
            <StateSign kind="blocking" />
            {applySelectionError}
          </p>
        ) : null}

        {filteredEntries.length === 0 ? (
          <p className="review-note">Aucun changement pour ce filtre.</p>
        ) : (
          <div className="review-table-scroll" role="region" aria-label="Détail des lignes comparées" tabIndex={0}>
            <table className="register-table" data-register="synthese">
              <thead>
                <tr>
                  {readOnly ? null : <th scope="col"><span className="sr-only">Sélection</span></th>}
                  <th scope="col">Changement</th>
                  {mode === "inline" ? (
                    <>
                      <th scope="col">Désignation</th>
                      <th scope="col" data-figure="">Quantité</th>
                      <th scope="col">Page</th>
                      <th scope="col">Champs modifiés</th>
                    </>
                  ) : (
                    <>
                      <th scope="col">Extraction actuelle</th>
                      <th scope="col" data-figure="">Quantité</th>
                      <th scope="col">Extraction de comparaison</th>
                      <th scope="col" data-figure="">Quantité</th>
                    </>
                  )}
                  <th scope="col" data-figure="">Score</th>
                </tr>
              </thead>
              <tbody>
                {filteredEntries.map((entry) => {
                  const selectableId = entry.baseItem?.id ?? "";
                  return (
                    <DiffRow
                      key={entry.key}
                      entry={entry}
                      mode={mode}
                      readOnly={readOnly}
                      selected={selectableId.length > 0 && selectedIds.has(selectableId)}
                      onSelectionChange={(nextSelected) => {
                        if (!selectableId) return;
                        toggleItemSelection(selectableId, nextSelected);
                      }}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
