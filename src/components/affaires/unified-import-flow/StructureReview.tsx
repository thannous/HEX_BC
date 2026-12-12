"use client";

import { useMemo } from "react";

import type {
  StructureDecision,
  StructurePreviewData,
} from "./types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { NativeSelect } from "@/components/ui/native-select";
import { workbookRowLabel, worksheetRow } from "@/lib/imports/row-location";
import { UiText } from "@/components/i18n/ui-copy";

/** A candidate's row, worded as the item list words it (« Ligne 5 de la feuille (ligne du tableau 3) »). */
function candidateRowLabel(candidate: StructurePreviewData["candidates"][number], sheetFirstRow: number | null | undefined) {
  return candidate.source_row_number
    ? workbookRowLabel(candidate.source_row_number, worksheetRow(candidate.source_row_number, sheetFirstRow))
    : `Ligne importée ${candidate.row_index + 1}`;
}

type StructureReviewProps = {
  preview: StructurePreviewData | null;
  decisions: StructureDecision[];
  isLoading: boolean;
  onChange: (decisions: StructureDecision[]) => void;
};

export function buildDefaultStructureDecisions(
  preview: StructurePreviewData,
): StructureDecision[] {
  return preview.candidates.map((candidate) =>
    candidate.suggested_kind === "section"
      ? {
          rowIndex: candidate.row_index,
          kind: "section",
          level: candidate.suggested_level ?? 1,
        }
      : {
          rowIndex: candidate.row_index,
          kind: "line",
          level: null,
        },
  );
}

export function getStructureReviewError(
  preview: StructurePreviewData | null,
  decisions: StructureDecision[],
): string | null {
  if (!preview) return null;

  const decisionsByRow = new Map(
    decisions.map((decision) => [decision.rowIndex, decision]),
  );
  let hasLevelOneSection = false;

  for (const candidate of preview.candidates) {
    const decision = decisionsByRow.get(candidate.row_index);
    if (!decision) {
      const label = candidateRowLabel(candidate, preview.sheet_first_row);
      return `La ${label.charAt(0).toLowerCase()}${label.slice(1)} doit être qualifiée.`;
    }

    if (decision.kind === "section" && decision.level === 2 && !hasLevelOneSection) {
      return `La section « ${candidate.title} » ne peut pas être de niveau 2 sans section de niveau 1 précédente.`;
    }

    if (decision.kind === "section" && decision.level === 1) {
      hasLevelOneSection = true;
    }
  }

  return null;
}

function replaceDecision(
  decisions: StructureDecision[],
  nextDecision: StructureDecision,
) {
  return decisions.map((decision) =>
    decision.rowIndex === nextDecision.rowIndex ? nextDecision : decision,
  );
}

export function StructureReview({
  preview,
  decisions,
  isLoading,
  onChange,
}: StructureReviewProps) {
  const decisionsByRow = useMemo(
    () => new Map(decisions.map((decision) => [decision.rowIndex, decision])),
    [decisions],
  );
  const validationError = useMemo(
    () => getStructureReviewError(preview, decisions),
    [decisions, preview],
  );

  if (isLoading) {
    return (
      <div data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card" aria-busy="true">
        <div className="h-4 w-44 animate-pulse rounded-tag bg-border" />
        <div className="mt-4 h-20 animate-pulse rounded-card bg-muted" />
      </div>
    );
  }

  if (!preview) return null;
  // Rows the « PU de vente imposé HT » column leaves without a PU: « Non chiffrée », never at 0 €.
  const notPricedRows = preview.summary.not_priced_rows;

  if (!preview.candidates.length && !notPricedRows && !validationError) {
    return (
      <p className="text-sm text-foreground-secondary">
        {preview.summary.total_rows} ligne(s) lue(s)
        {preview.summary.zero_price_rows > 0 && ` · ${preview.summary.zero_price_rows} sans prix source`}
        {preview.summary.ignored_footer_rows > 0 && ` · ${preview.summary.ignored_footer_rows} en pied de tableau ignorée(s)`}
      </p>
    );
  }

  return (
    <section data-slot="card" className="rounded-card border border-border bg-surface shadow-card p-card" aria-labelledby="structure-review-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3
            id="structure-review-title"
            className="text-sm font-semibold text-foreground"
          >
            Structure du DPGF
          </h3>
          <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
            {notPricedRows > 0
              ? "Confirmez les titres détectés. Les lignes sans PU de vente imposé seront créées « Non chiffrée », jamais à 0 €."
              : "Confirmez les titres détectés. Les lignes ordinaires sans prix seront conservées avec une valeur de 0 €."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="rounded-full bg-info-subtle px-2 py-1 font-medium text-info">
            {preview.summary.candidate_rows} titre(s)
          </span>
          {notPricedRows > 0 ? (
            <span className="rounded-full bg-warning-subtle px-2 py-1 font-medium text-warning">
              {notPricedRows} ligne(s) « Non chiffrée »
            </span>
          ) : null}
          {preview.summary.zero_price_rows > 0 ? (
            <span className="rounded-full bg-warning-subtle px-2 py-1 font-medium text-warning">
              {preview.summary.zero_price_rows} ligne(s) sans prix source
            </span>
          ) : null}
          <span className="rounded-full bg-muted px-2 py-1 font-medium text-muted-foreground">
            <UiText value="{count} pied(s) ignoré(s)" values={{ count: preview.summary.ignored_footer_rows }} />
          </span>
        </div>
      </div>

      {preview.candidates.length === 0 ? (
        <p className="mt-4 rounded-card border border-border bg-surface-subtle px-4 py-4 text-sm text-muted-foreground">
          Aucun titre candidat n&apos;a été détecté. Toutes les lignes opérationnelles
          seront importées dans la section racine.
        </p>
      ) : (
        <div className="mt-4 space-y-2">
          {preview.candidates.map((candidate) => {
            const decision = decisionsByRow.get(candidate.row_index);
            if (!decision) return null;

            const sourceLabel = [candidate.sheet_name, candidateRowLabel(candidate, preview.sheet_first_row)]
              .filter(Boolean)
              .join(" · ");
            const isIndented =
              decision.kind === "section" && decision.level === 2;

            return (
              <div
                key={candidate.row_index}
                className={`grid gap-4 rounded-card border border-border bg-surface p-4 md:grid-cols-[minmax(0,1fr)_9rem_8rem] md:items-center ${
                  isIndented ? "ml-4 border-l-4 border-l-info-border" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium text-foreground">
                      {candidate.title}
                    </p>
                    <span
                      className={`rounded-full px-2 py-1 text-micro font-semibold uppercase tracking-wide ${
                        candidate.confidence === "high"
                          ? "bg-success-subtle text-success"
                          : "bg-warning-subtle text-warning"
                      }`}
                    >
                      Confiance {candidate.confidence === "high" ? "forte" : "moyenne"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {sourceLabel || `Ligne importée ${candidate.row_index + 1}`}
                    {candidate.reasons.includes("bold_designation")
                      ? " · titre en gras"
                      : " · détection sémantique"}
                  </p>
                </div>

                <label className="text-xs font-medium text-muted-foreground">
                  Type
                  <NativeSelect
                    size="sm"
                    wrapperClassName="mt-1"
                    aria-label={`Type de ${candidate.title}`}
                    value={decision.kind}
                    onChange={(event) => {
                      const kind = event.target.value;
                      const nextDecision: StructureDecision =
                        kind === "section"
                          ? {
                              rowIndex: candidate.row_index,
                              kind: "section",
                              level:
                                decision.kind === "section" ? decision.level : 1,
                            }
                          : {
                              rowIndex: candidate.row_index,
                              kind: kind === "ignore" ? "ignore" : "line",
                              level: null,
                            };
                      onChange(replaceDecision(decisions, nextDecision));
                    }}
                  >
                    <option value="section">Section</option>
                    <option value="line">Ligne</option>
                    <option value="ignore">Ignorer</option>
                  </NativeSelect>
                </label>

                <label className="text-xs font-medium text-muted-foreground">
                  Niveau
                  <NativeSelect
                    size="sm"
                    wrapperClassName="mt-1"
                    aria-label={`Niveau de ${candidate.title}`}
                    className="disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={decision.kind !== "section"}
                    value={decision.kind === "section" ? decision.level : ""}
                    onChange={(event) => {
                      if (decision.kind !== "section") return;
                      onChange(
                        replaceDecision(decisions, {
                          ...decision,
                          level: event.target.value === "2" ? 2 : 1,
                        }),
                      );
                    }}
                  >
                    {decision.kind !== "section" && <option value="">—</option>}
                    <option value="1">Niveau 1</option>
                    <option value="2">Niveau 2</option>
                  </NativeSelect>
                </label>
              </div>
            );
          })}
        </div>
      )}

      {validationError && (
        <Alert variant="danger" className="mt-4">
          <AlertDescription className="text-danger">{validationError}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}
