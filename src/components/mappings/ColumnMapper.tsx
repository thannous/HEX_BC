"use client";

import { useId, useMemo, useState } from "react";

import { EmptyState } from "@/components/layout/empty-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/chips";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterCard } from "@/components/ui/register-card";
import { cn } from "@/lib/utils";
import type {
  MappingConfidenceBand,
  MappingSuggestionConfidence,
  MappingSuggestionOrigin,
} from "@/lib/mappings/server";

type TargetFieldOption = {
  value: string;
  label: string;
  required?: boolean;
  // Grouped options (sub-lot 2.3): check columns, workbook parameters and recognised but
  // unsupported columns are listed apart from the values an estimate line receives.
  group?: string;
};

const TARGET_GROUP_LABELS: Record<string, string> = {
  control: "Colonnes de contrôle (jamais importées)",
  param: "Paramètres du classeur",
  unsupported: "Reconnues, non prises en charge",
};

export type ColumnMapping = Record<string, string>;

// Confidence badge helpers (UX2-010)
const EMPTY_SAMPLE_VALUES: Record<string, string[]> = {};

const CONFIDENCE_LABELS: Record<MappingConfidenceBand, string> = {
  high: "Confiance élevée",
  medium: "Confiance moyenne",
  low: "Confiance faible",
};

const CONFIDENCE_VARIANTS: Record<MappingConfidenceBand, NonNullable<BadgeProps["variant"]>> = {
  high: "success",
  medium: "warning",
  low: "danger",
};

const ORIGIN_LABELS: Record<MappingSuggestionOrigin, string> = {
  template: "Modèle",
  profile: "Profil déclaré",
  memory: "Mémoire",
  heuristic: "Heuristique",
};

function ConfidenceBadge({ confidence }: { confidence: MappingSuggestionConfidence }) {
  const label = CONFIDENCE_LABELS[confidence.band];
  const originLabel = ORIGIN_LABELS[confidence.origin];
  const scorePercent = Math.round(confidence.score * 100);

  return (
    <Badge variant={CONFIDENCE_VARIANTS[confidence.band]} size="sm">
      <span aria-hidden="true">
        {confidence.band === "high" ? "✓" : confidence.band === "medium" ? "∼" : "✗"}
      </span>
      {label}
      <span className="sr-only">{` (${scorePercent} %, origine : ${originLabel})`}</span>
    </Badge>
  );
}

type FilterMode = "all" | "mapped" | "unmapped";

/** Natural sort: col_1, col_2, ... col_10 instead of col_1, col_10, col_11 */
function naturalSortKey(value: string): [string, number] {
  const match = value.match(/^(.+?)(\d+)$/);
  if (!match) return [value, 0];
  return [match[1], Number(match[2])];
}

function naturalCompare(a: string, b: string): number {
  const [prefixA, numA] = naturalSortKey(a);
  const [prefixB, numB] = naturalSortKey(b);

  const prefixCompare = prefixA.localeCompare(prefixB);
  if (prefixCompare !== 0) return prefixCompare;

  return numA - numB;
}

export function ColumnMapper({
  sourceColumns,
  mapping,
  targetFields,
  sampleValues = EMPTY_SAMPLE_VALUES,
  confidenceBySource,
  disabled = false,
  showStatus = true,
  onChange,
}: {
  sourceColumns: string[];
  mapping: ColumnMapping;
  targetFields: TargetFieldOption[];
  sampleValues?: Record<string, string[]>;
  confidenceBySource?: Record<string, MappingSuggestionConfidence>;
  disabled?: boolean;
  /** False when the page says itself what is left to associate, beside the button it blocks. */
  showStatus?: boolean;
  onChange: (next: ColumnMapping) => void;
}) {
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const conflictId = useId();
  // One polite message for the whole mapper: the conflict a change creates is announced once,
  // although two rows show it (MWG accessible error announcement).
  const [conflictAnnouncement, setConflictAnnouncement] = useState("");

  const requiredTargets = targetFields.filter((field) => field.required).map((field) => field.value);
  const visibleMappings = useMemo(() => {
    const entries: Array<[string, string]> = [];
    for (const sourceColumn of sourceColumns) {
      const target = mapping[sourceColumn];
      if (target) {
        entries.push([sourceColumn, target]);
      }
    }
    return entries;
  }, [sourceColumns, mapping]);

  const mappedTargets = useMemo(() => new Set(visibleMappings.map(([, target]) => target)), [visibleMappings]);
  const missingRequiredTargets = requiredTargets.filter((required) => !mappedTargets.has(required));

  const duplicateTargetMap = useMemo(() => {
    const targetToSources = new Map<string, string[]>();
    for (const [source, target] of visibleMappings) {
      if (!target) continue;
      const existing = targetToSources.get(target) ?? [];
      existing.push(source);
      targetToSources.set(target, existing);
    }
    const duplicates = new Map<string, string[]>();
    for (const [target, sources] of targetToSources.entries()) {
      if (sources.length > 1) {
        duplicates.set(target, sources);
      }
    }
    return duplicates;
  }, [visibleMappings]);

  // Smart sorting: mapped columns first, then natural sort
  const sortedAndFilteredColumns = useMemo(() => {
    const mapped: string[] = [];
    const unmapped: string[] = [];

    for (const col of sourceColumns) {
      if (mapping[col]) {
        mapped.push(col);
      } else {
        unmapped.push(col);
      }
    }

    mapped.sort(naturalCompare);
    unmapped.sort(naturalCompare);

    const sorted = [...mapped, ...unmapped];

    if (filterMode === "mapped") return sorted.filter((col) => mapping[col]);
    if (filterMode === "unmapped") return sorted.filter((col) => !mapping[col]);
    return sorted;
  }, [sourceColumns, mapping, filterMode]);

  const mappedCount = visibleMappings.length;
  const ignoredCount = sourceColumns.length - mappedCount;
  const showConfidence = sourceColumns.some((source) => mapping[source] && confidenceBySource?.[source] &&
    confidenceBySource[source].band !== "high");
  const optionGroups = targetFields.reduce<Array<{ group: string; options: TargetFieldOption[] }>>(
    (groups, field) => {
      const group = field.group ?? "value";
      const existing = groups.find((entry) => entry.group === group);
      if (existing) existing.options.push(field);
      else groups.push({ group, options: [field] });
      return groups;
    },
    []
  );
  function setMapping(sourceColumn: string, nextTarget: string) {
    if (disabled) return;

    const next = { ...mapping };

    if (!nextTarget) {
      delete next[sourceColumn];
    } else {
      next[sourceColumn] = nextTarget;
    }

    const others = nextTarget
      ? sourceColumns.filter((column) => column !== sourceColumn && next[column] === nextTarget)
      : [];
    setConflictAnnouncement(
      others.length > 0
        ? `Conflit : « ${getTargetLabel(nextTarget)} » aussi assigné à ${others.join(", ")}`
        : ""
    );
    onChange(next);
  }

  function getTargetLabel(targetValue: string): string {
    return targetFields.find((f) => f.value === targetValue)?.label ?? targetValue;
  }

  return (
    <RegisterCard
      flush
      title="Correspondance des colonnes"
      actions={sourceColumns.length === 0 ? undefined : (
        <ChoiceChips
          variant="filter"
          label="Filtrer les colonnes"
          value={filterMode}
          onValueChange={(value) => setFilterMode(value as FilterMode)}
          options={[
            { value: "all", label: "Toutes", count: sourceColumns.length },
            { value: "mapped", label: "Associées", count: mappedCount },
            { value: "unmapped", label: "Ignorées", count: ignoredCount },
          ]}
        />
      )}
    >
      <p className="sr-only" aria-live="polite">
        {conflictAnnouncement}
      </p>
      {showStatus ? (
        <p className="px-6 pb-2 text-sm text-muted-foreground empty:hidden" role="status">
          {duplicateTargetMap.size ? "Corrigez les associations en double" :
            missingRequiredTargets.length ? `À associer · ${missingRequiredTargets.map(getTargetLabel).join(", ")}` : null}
        </p>
      ) : null}

      {sourceColumns.length === 0 ? (
        <EmptyState variant="compact" title="Aucune colonne détectée" />
      ) : (
        <div
          className="table-scroll relative overflow-x-auto"
          role="region"
          aria-label="Colonnes source et champs cibles"
          tabIndex={0}
        >
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Colonne source</th>
                <th scope="col">Aperçu</th>
                {showConfidence && <th scope="col">Confiance</th>}
                <th scope="col">Champ cible</th>
              </tr>
            </thead>
            <tbody>
              {sortedAndFilteredColumns.map((sourceColumn, rowIndex) => {
                const currentTarget = mapping[sourceColumn] ?? "";
                const isMapped = Boolean(currentTarget);
                const duplicateSources = currentTarget ? duplicateTargetMap.get(currentTarget) : undefined;
                const hasDuplicateConflict = duplicateSources && duplicateSources.length > 1;
                const rowConflictId = `${conflictId}-conflict-${rowIndex}`;
                const samples = sampleValues[sourceColumn] ?? [];
                const confidence = confidenceBySource?.[sourceColumn] ?? null;

                return (
                  <tr
                    key={sourceColumn}
                    className={hasDuplicateConflict ? "bg-warning-light" : undefined}
                  >
                    <td>
                      <span className="sr-only">{isMapped ? "Associée · " : "Ignorée · "}</span>
                      <span className="font-medium text-foreground">{sourceColumn}</span>
                    </td>
                    <td>
                      {samples.length > 0 ? (
                        <span className="text-xs text-muted-foreground">
                          {samples.join(", ")}
                        </span>
                      ) : (
                        <span className="text-xs text-subtle-foreground">—</span>
                      )}
                    </td>
                    {showConfidence && (
                      <td>
                        {isMapped && confidence && confidence.band !== "high" ? (
                          <ConfidenceBadge confidence={confidence} />
                        ) : (
                          <span className="text-xs text-subtle-foreground">—</span>
                        )}
                      </td>
                    )}
                    <td>
                      <div className="flex min-w-48 flex-col gap-1">
                        <NativeSelect
                          size="sm"
                          aria-label={`Champ cible pour ${sourceColumn}`}
                          aria-invalid={hasDuplicateConflict || undefined}
                          aria-describedby={hasDuplicateConflict ? rowConflictId : undefined}
                          className={cn(hasDuplicateConflict && "border-warning-border ring-3 ring-warning/20")}
                          value={currentTarget}
                          onChange={(event) => setMapping(sourceColumn, event.target.value)}
                          disabled={disabled}
                        >
                          <option value="">Ignorer cette colonne</option>
                          {optionGroups.map(({ group, options }) => {
                            const renderedOptions = options.map((target) => (
                              <option key={target.value} value={target.value}>
                                {target.label}
                                {target.required ? " *" : ""}
                              </option>
                            ));
                            return group === "value" ? (
                              renderedOptions
                            ) : (
                              <optgroup key={group} label={TARGET_GROUP_LABELS[group] ?? group}>
                                {renderedOptions}
                              </optgroup>
                            );
                          })}
                        </NativeSelect>
                        {hasDuplicateConflict ? (
                          <div className="flex flex-wrap items-center gap-2 text-micro text-warning">
                            <span id={rowConflictId}>
                              Conflit : « {getTargetLabel(currentTarget)} » aussi assigné à{" "}
                              {duplicateSources.filter((s) => s !== sourceColumn).join(", ")}
                            </span>
                            <Button
                              variant="link"
                              size="xs"
                              className="text-micro text-warning"
                              onClick={() => setMapping(sourceColumn, "")}
                              disabled={disabled}
                            >
                              Retirer
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </RegisterCard>
  );
}
