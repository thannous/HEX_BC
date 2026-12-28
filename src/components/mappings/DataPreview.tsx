"use client";

import { EmptyTableRow } from "@/components/layout/empty-state";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterCard } from "@/components/ui/register-card";
import { MAPPING_TARGET_FIELD_OPTIONS } from "@/lib/mappings/target-fields";
import { plural } from "@/lib/text/plural";

export type MappingValidation = {
  is_valid: boolean;
  missing_required_fields: string[];
  duplicate_target_assignments: Array<{ target: string; sources: string[] }>;
  mapped_sources_count: number;
  mapped_targets_count: number;
};

export type MappingPreviewRow = {
  row_index: number;
  raw_row: Record<string, unknown>;
  mapped_row: Record<string, unknown>;
  missing_required_fields: string[];
};

export type DuplicatesSummary = {
  total_groups: number;
  total_rows_impacted: number;
};

/** The word of a field, as in the list of columns. */
function targetLabel(field: string) {
  return MAPPING_TARGET_FIELD_OPTIONS.find(({ value }) => value === field)?.label ?? field;
}

function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// The majoration column keeps its declared unit (%, coefficient, OPTIMA additive) as written.
function readMappedMajoration(mappedRow: Record<string, unknown>) {
  return (
    mappedRow.h_mo_majoration_percent ??
    mappedRow.h_mo_majoration_coefficient ??
    mappedRow.h_mo_majoration_additive ??
    mappedRow.h_mo_majoration
  );
}

export function DataPreview({
  rows,
  validation,
  duplicates,
  isLoading,
  previewLimit,
  onPreviewLimitChange,
}: {
  rows: MappingPreviewRow[];
  /** What still blocks the import, for a step that does not show the columns. */
  validation?: MappingValidation | null;
  duplicates: DuplicatesSummary | null;
  isLoading: boolean;
  previewLimit?: number;
  onPreviewLimitChange?: (limit: number) => void;
}) {
  const hasNumber = rows.some((row) => row.mapped_row.dpgf_number != null);
  const hasArticle = rows.some((row) => row.mapped_row.hex_code != null);
  const hasFamily = rows.some((row) => row.mapped_row.supply_type != null);
  const hasMarkup = rows.some((row) => readMappedMajoration(row.mapped_row) != null);
  // Only a row to complete is marked: without one, the column would repeat the same word on every row.
  const hasIncomplete = rows.some((row) => row.missing_required_fields.length > 0);
  const columnCount = 5 + [hasNumber, hasArticle, hasFamily, hasMarkup, hasIncomplete].filter(Boolean).length;
  return (
    <RegisterCard
      flush
      title="Aperçu des lignes"
      actions={previewLimit !== undefined && onPreviewLimitChange ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Lignes :
          <NativeSelect
            size="sm"
            wrapperClassName="w-auto"
            value={previewLimit}
            onChange={(event) => onPreviewLimitChange(Number(event.target.value))}
          >
            <option value={20}>20</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={200}>200</option>
          </NativeSelect>
        </label>
      ) : undefined}
    >
      {validation && validation.missing_required_fields.length > 0 ? (
        <div className="px-6 pb-4">
          <Alert variant="info">
            <AlertTitle>Champs à associer</AlertTitle>
            <ul className="mt-1 list-inside list-disc text-sm text-foreground-secondary">
              {validation.missing_required_fields.map((field) => (
                <li key={field}>{targetLabel(field)}</li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}

      {validation && validation.duplicate_target_assignments.length > 0 ? (
        <div className="px-6 pb-4">
          <Alert variant="warning">
            <AlertTitle>Champs en double</AlertTitle>
            <ul className="mt-1 list-inside list-disc text-foreground-secondary">
              {validation.duplicate_target_assignments.map((entry) => (
                <li key={entry.target}>
                  <span className="font-medium">{targetLabel(entry.target)}</span> assigné à : {entry.sources.join(", ")}
                </li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}

      <div
        className="table-scroll relative max-h-[45vh] overflow-auto border-t border-border-subtle"
        role="region"
        aria-label="Lignes du bordereau"
        tabIndex={0}
      >
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              {hasNumber && <th scope="col">N° de poste DPGF</th>}
              {hasArticle && <th scope="col">Référence article</th>}
              <th scope="col">Désignation</th>
              <th scope="col" className="text-right">Quantité</th>
              <th scope="col">Unité</th>
              <th scope="col" className="text-right">Prix fourniture</th>
              {hasFamily && <th scope="col">Famille FO</th>}
              {hasMarkup && <th scope="col">Majoration MO</th>}
              {hasIncomplete && <th scope="col">État</th>}
            </tr>
          </thead>
          <tbody aria-busy={isLoading || undefined}>
            {isLoading ? (
              <tr>
                <td colSpan={columnCount} className="py-8 text-center text-sm text-muted-foreground">
                  <span role="status">Chargement de l&apos;aperçu…</span>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <EmptyTableRow
                colSpan={columnCount}
                variant="compact"
                title="Aucun aperçu disponible"
              />
            ) : (
              rows.map((row) => {
                const hasMissingRequired = row.missing_required_fields.length > 0;

                return (
                  <tr key={row.row_index}>
                    <td>{row.row_index + 1}</td>
                    {hasNumber && <td className="font-mono">{normalizeCell(row.mapped_row.dpgf_number)}</td>}
                    {hasArticle && <td>{normalizeCell(row.mapped_row.hex_code)}</td>}
                    <td>{normalizeCell(row.mapped_row.designation)}</td>
                    <td className="text-right font-mono tabular-nums">{normalizeCell(row.mapped_row.quantity)}</td>
                    <td>{normalizeCell(row.mapped_row.unit)}</td>
                    <td className="text-right font-mono tabular-nums">{normalizeCell(row.mapped_row.unit_price_ht)}</td>
                    {hasFamily && <td>{normalizeCell(row.mapped_row.supply_type)}</td>}
                    {hasMarkup && <td>{normalizeCell(readMappedMajoration(row.mapped_row))}</td>}
                    {hasIncomplete && (
                      <td>{hasMissingRequired ? <Badge variant="warning" size="sm">À compléter</Badge> : null}</td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {duplicates && duplicates.total_groups > 0 && (
        <div className="border-t border-border-subtle px-6 py-2 text-xs text-warning">
          {plural(duplicates.total_groups, "groupe de doublons détecté", "groupes de doublons détectés")} - {plural(duplicates.total_rows_impacted, "ligne concernée", "lignes concernées")}
        </div>
      )}
    </RegisterCard>
  );
}
