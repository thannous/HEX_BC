"use client";

import type { ReactNode } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { TaskOutcome } from "@/components/ui/task-dialog";
import type { TakeoffPreviewConversionResponse } from "@/lib/takeoff/client";
import { plural } from "@/lib/text/plural";

export const IMPACT_TITLE = "Aperçu d’impact";

/**
 * The impact preview of the takeoff on the estimate, computed by the server for the chosen section and read first: the
 * lines retained against those left out, then where they go (the version, its status, the section chosen under) and what
 * the mapping rules change. Computed without a click; on failure, said with « Réessayer ». Each new computation is
 * announced in a polite status, the section named, since nothing else tells a screen reader it changed. Every count is
 * the preview's: the lines excluded at the review too (its lines less those it retains), never a count the review read
 * before it (the re-check of 0fd09a20, finding 4: another reviewer may have excluded a line since).
 */
export function TakeoffApplyImpact({
  previewData,
  previewError,
  isLoadingPreview,
  sourceFileName,
  targetVersionLabel,
  targetSectionLabel,
  isSubmitting,
  onRetry,
  children,
}: {
  previewData: TakeoffPreviewConversionResponse | null;
  previewError: string | null;
  isLoadingPreview: boolean;
  sourceFileName?: string | null;
  targetVersionLabel?: string | null;
  targetSectionLabel: string;
  isSubmitting: boolean;
  onRetry: () => void;
  /** The choice of the section, under the destination it changes. */
  children?: ReactNode;
}) {
  const summary = previewData?.summary ?? null;
  const retained = summary?.included_count ?? 0;
  const leftOut = summary ? summary.total_count - summary.included_count + summary.excluded_by_mapping_count : 0;
  return (
    <TaskOutcome label={IMPACT_TITLE}
      figure={{ label: "Lignes retenues", value: summary ? String(retained) : "—",
        unit: summary ? (retained > 1 ? "lignes partent" : "ligne part") : undefined,
        note: summary ? <>Source : <span className="text-foreground-secondary [overflow-wrap:anywhere]">{sourceFileName ?? "métré"}</span></> : undefined }}
      segments={summary ? [{ value: retained, tone: "ink", label: "Retenues" }, { value: leftOut, tone: "soft", label: "Écartées" }] : undefined}
      barLabel="Lignes du métré"
      details={[
        { term: "Devis", value: targetVersionLabel ?? "Brouillon ouvert", mono: false },
        { term: "Statut", value: "Brouillon", mono: false },
        ...(summary ? [
          { term: "Écartées", value: String(leftOut) },
          { term: "Ouvrages", value: String(summary.assembly_insertions_count) },
          { term: "Modifiées par une règle", value: String(summary.transformed_count) },
        ] : []),
      ]}>
      {children}
      {/* Present from the first frame, so that each change of its text is announced. */}
      <p role="status" className={isLoadingPreview ? "m-0 text-xs text-muted-foreground" : "sr-only"}>
        {isLoadingPreview
          ? "Calcul de l’aperçu d’impact…"
          : previewData
            ? `Aperçu d’impact à jour pour « ${targetSectionLabel} » : ${plural(previewData.summary.included_count, "ligne retenue", "lignes retenues")}.`
            : ""}
      </p>
      {previewError ? (
        <Alert variant="danger">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="min-w-0">{previewError}</p>
            <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={isSubmitting}>
              Réessayer
            </Button>
          </div>
        </Alert>
      ) : null}
    </TaskOutcome>
  );
}
