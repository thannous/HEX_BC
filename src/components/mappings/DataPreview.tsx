"use client";

import { EmptyTableRow } from "@/components/layout/empty-state";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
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
  validation: MappingValidation | null;
  duplicates: DuplicatesSummary | null;
  isLoading: boolean;
  previewLimit?: number;
  onPreviewLimitChange?: (limit: number) => void;
}) {
  const hasNumber = rows.some((row) => row.mapped_row.dpgf_number != null);
  const hasArticle = rows.some((row) => row.mapped_row.hex_code != null);
  const hasFamily = rows.some((row) => row.mapped_row.supply_type != null);
  const hasMarkup = rows.some((row) => readMappedMajoration(row.mapped_row) != null);
  const columnCount = 6 + [hasNumber, hasArticle, hasFamily, hasMarkup].filter(Boolean).length;
  return (
    <section
      aria-labelledby="mapping-preview-title"
      data-slot="card" className="min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card"
    >
      <div className="border-b border-border px-4 py-2">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 id="mapping-preview-title" className="text-sm font-semibold text-foreground">
              Aperçu des lignes
            </h2>
          </div>

          {previewLimit !== undefined && onPreviewLimitChange ? (
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted-foreground" htmlFor="preview-limit">
                Lignes :
              </label>
              <NativeSelect
                id="preview-limit"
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
            </div>
          ) : null}
        </div>
      </div>

      {validation && validation.missing_required_fields.length > 0 ? (
        <div className="px-4 pt-4 sm:px-6">
          <Alert variant="info">
            <AlertTitle>Champs à associer</AlertTitle>
            <ul className="mt-1 list-inside list-disc text-sm text-foreground-secondary">
              {validation.missing_required_fields.map((field) => (
                <li key={field}>{field}</li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}

      {validation && validation.duplicate_target_assignments.length > 0 ? (
        <div className="px-4 pt-4 sm:px-6">
          <Alert variant="warning">
            <AlertTitle>Cibles dupliquées</AlertTitle>
            <ul className="mt-1 list-inside list-disc text-foreground-secondary">
              {validation.duplicate_target_assignments.map((entry) => (
                <li key={entry.target}>
                  <span className="font-medium">{entry.target}</span> assigné à : {entry.sources.join(", ")}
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
              <th scope="col">Quantité</th>
              <th scope="col">Unité</th>
              <th scope="col">Prix fourniture</th>
              {hasFamily && <th scope="col">Famille FO</th>}
              {hasMarkup && <th scope="col">Majoration MO</th>}
              <th scope="col">État</th>
            </tr>
          </thead>
          <tbody aria-busy={isLoading || undefined}>
            {isLoading ? (
              <tr>
                <td colSpan={columnCount} className="py-8 text-center text-sm text-muted-foreground">
                  <span role="status">Chargement de l’aperçu…</span>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <EmptyTableRow
                colSpan={columnCount}
                variant="compact"
                title="Aucun aperçu disponible"
                description="Sélectionnez un import et associez au moins une colonne."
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
                    <td>{normalizeCell(row.mapped_row.quantity)}</td>
                    <td>{normalizeCell(row.mapped_row.unit)}</td>
                    <td>{normalizeCell(row.mapped_row.unit_price_ht)}</td>
                    {hasFamily && <td>{normalizeCell(row.mapped_row.supply_type)}</td>}
                    {hasMarkup && <td>{normalizeCell(readMappedMajoration(row.mapped_row))}</td>}
                    <td>
                      <Badge variant={hasMissingRequired ? "warning" : "success"} size="sm">
                        {hasMissingRequired ? "À compléter" : "OK"}
                      </Badge>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {duplicates && duplicates.total_groups > 0 && (
        <div className="border-t border-border px-4 py-2 text-xs text-warning">
          {plural(duplicates.total_groups, "groupe de doublons détecté", "groupes de doublons détectés")} · {plural(duplicates.total_rows_impacted, "ligne concernée", "lignes concernées")}
        </div>
      )}
    </section>
  );
}
