"use client";

import dynamic from "next/dynamic";
import { startTransition, useCallback, useEffect, useRef, useState } from "react";

import { previewUnifiedImportFlowLines } from "@/app/dashboard/affaires/_actions/import-flow";
import type { ImportFlowLinesPreview } from "@/lib/affaires/import-flow-results";
import type { ColumnMapping } from "@/components/mappings/ColumnMapper";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type { MappingTemplateExactMatch } from "@/lib/mappings/server";

import {
  buildDefaultStructureDecisions,
  getStructureReviewError,
  StructureReview,
} from "./StructureReview";
import { fetchApi } from "./api";
import { ImportLinesPreview } from "./ImportLinesPreview";
import {
  mappingNeedsLinesPreview,
  type DuplicatesSummary,
  type MappingPreviewRow,
  type MappingValidation,
  type PreviewData,
  type PreviewStepResult,
  type StructureDecision,
  type StructurePreviewData,
} from "./types";
import { ArrowRightIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { accepted } from "@/lib/http/action-refusal";

const LazyDataPreview = dynamic(
  () =>
    import("@/components/mappings/DataPreview").then((mod) => ({
      default: mod.DataPreview,
    })),
  {
    ssr: false,
    loading: () => (
      <div data-slot="card" className="rounded-card border border-border bg-surface p-8 text-center text-sm text-muted-foreground">
        Chargement de l&apos;aperçu…
      </div>
    ),
  },
);

type PreviewStepProps = {
  importId: string;
  projectId: string;
  mapping: ColumnMapping;
  wasAutoAdvanced?: boolean;
  templateExactMatch?: MappingTemplateExactMatch | null;
  onEditMapping?: () => void;
  onBack?: () => void;
  onNext: (data: PreviewStepResult) => void;
};

export function PreviewStep({
  importId,
  projectId,
  mapping,
  wasAutoAdvanced,
  templateExactMatch,
  onEditMapping,
  onBack,
  onNext,
}: PreviewStepProps) {
  const [rows, setRows] = useState<MappingPreviewRow[]>([]);
  const [validation, setValidation] = useState<MappingValidation | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicatesSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewLimit, setPreviewLimit] = useState(50);
  const requestIdRef = useRef(0);
  const [structurePreview, setStructurePreview] =
    useState<StructurePreviewData | null>(null);
  const [structureDecisions, setStructureDecisions] = useState<StructureDecision[]>([]);
  const [isStructureLoading, setIsStructureLoading] = useState(true);
  const [structureError, setStructureError] = useState<string | null>(null);
  const structureRequestIdRef = useRef(0);
  const needsLinesPreview = mappingNeedsLinesPreview(mapping);
  const [linesPreview, setLinesPreview] = useState<ImportFlowLinesPreview | null>(null);
  const [isLinesPreviewLoading, setIsLinesPreviewLoading] = useState(needsLinesPreview);
  const [linesPreviewError, setLinesPreviewError] = useState<string | null>(null);
  const [linesPreviewAttempt, setLinesPreviewAttempt] = useState(0);
  // undefined: the server resolves the role from the workbook rate; null: explicitly none.
  const [selectedLaborRoleId, setSelectedLaborRoleId] = useState<string | null | undefined>(undefined);
  const [selectedSaleCoefficients, setSelectedSaleCoefficients] = useState<
    { fo: number; mo: number } | undefined
  >(undefined);
  const linesRequestIdRef = useRef(0);

  const handlePreviewLimitChange = useCallback((limit: number) => {
    setPreviewLimit(limit);
    setIsLoading(true);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const requestId = ++requestIdRef.current;

    fetchApi<PreviewData>("/api/mappings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "preview",
        import_id: importId,
        mapping,
        limit: previewLimit,
      }),
    })
      .then((data) => {
        if (cancelled || requestIdRef.current !== requestId) {
          return;
        }

        setRows(data.rows ?? []);
        setValidation(data.validation ?? null);
        setDuplicates(data.duplicates ?? null);
      })
      .catch((err) => {
        if (cancelled || requestIdRef.current !== requestId) {
          return;
        }

        setError(userErrorMessage(err, "Impossible de charger l'aperçu."));
      })
      .finally(() => {
        if (!cancelled && requestIdRef.current === requestId) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [importId, mapping, previewLimit]);

  useEffect(() => {
    let cancelled = false;
    const requestId = ++structureRequestIdRef.current;

    setIsStructureLoading(true);
    setStructureError(null);

    fetchApi<StructurePreviewData>("/api/mappings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "structure-preview",
        import_id: importId,
        mapping,
      }),
    })
      .then((data) => {
        if (cancelled || structureRequestIdRef.current !== requestId) {
          return;
        }

        setStructurePreview(data);
        setStructureDecisions(buildDefaultStructureDecisions(data));
      })
      .catch((err) => {
        if (cancelled || structureRequestIdRef.current !== requestId) {
          return;
        }

        setStructureError(userErrorMessage(err, "Impossible de charger la structure du DPGF."));
      })
      .finally(() => {
        if (!cancelled && structureRequestIdRef.current === requestId) {
          setIsStructureLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [importId, mapping]);

  useEffect(() => {
    if (!needsLinesPreview) {
      setLinesPreview(null);
      setIsLinesPreviewLoading(false);
      return;
    }

    let cancelled = false;
    const requestId = ++linesRequestIdRef.current;
    setIsLinesPreviewLoading(true);
    setLinesPreviewError(null);

    previewUnifiedImportFlowLines({
      importId,
      projectId,
      mapping,
      ...(selectedLaborRoleId === undefined ? {} : { laborRoleId: selectedLaborRoleId }),
      ...(selectedSaleCoefficients === undefined ? {} : { saleCoefficients: selectedSaleCoefficients }),
    })
      .then((data) => {
        if (cancelled || linesRequestIdRef.current !== requestId) return;
        setLinesPreview(accepted(data));
      })
      .catch((err) => {
        if (cancelled || linesRequestIdRef.current !== requestId) return;
        setLinesPreviewError(
          userErrorMessage(err, "Impossible de calculer l'aperçu des lignes."),
        );
      })
      .finally(() => {
        if (!cancelled && linesRequestIdRef.current === requestId) {
          setIsLinesPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [importId, linesPreviewAttempt, mapping, needsLinesPreview, projectId, selectedLaborRoleId, selectedSaleCoefficients]);

  const roleChoiceRequired =
    needsLinesPreview && linesPreview?.laborRole.status === "choice_required";
  const resolvedLaborRoleId =
    selectedLaborRoleId !== undefined
      ? selectedLaborRoleId
      : linesPreview?.laborRole.status === "resolved"
        ? linesPreview.laborRole.roleId
        : undefined;
  // Sub-lot 2.8: the coefficients the preview priced with are those the v3 is created with.
  const resolvedSaleCoefficients =
    selectedSaleCoefficients ??
    (linesPreview?.saleCoefficients
      ? { fo: linesPreview.saleCoefficients.fo, mo: linesPreview.saleCoefficients.mo }
      : undefined);
  const isLinesPreviewBlocking =
    needsLinesPreview && (isLinesPreviewLoading || linesPreviewError !== null || roleChoiceRequired);

  const structureValidationError = getStructureReviewError(
    structurePreview,
    structureDecisions,
  );

  if (error || structureError) {
    return (
      <Alert variant="danger">
        <AlertDescription className="text-danger">{error ?? structureError}</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      {(templateExactMatch || wasAutoAdvanced) && (
        <Alert variant={templateExactMatch ? "success" : "info"}
          action={wasAutoAdvanced && onEditMapping
            ? <Button variant="outline" onClick={onEditMapping}>Modifier les colonnes</Button> : undefined}>
          {templateExactMatch
            ? <>Colonnes du modèle « {templateExactMatch.name} »{templateExactMatch.supplier_name && ` (${templateExactMatch.supplier_name})`}</>
            : "Colonnes associées automatiquement"}
        </Alert>
      )}
      <LazyDataPreview
        rows={rows}
        validation={validation}
        duplicates={duplicates}
        isLoading={isLoading}
        previewLimit={previewLimit}
        onPreviewLimitChange={handlePreviewLimitChange}
      />

      <StructureReview
        preview={structurePreview}
        decisions={structureDecisions}
        isLoading={isStructureLoading}
        onChange={setStructureDecisions}
      />

      {needsLinesPreview ? (
        <ImportLinesPreview
          preview={linesPreview}
          isLoading={isLinesPreviewLoading}
          error={linesPreviewError}
          selectedLaborRoleId={selectedLaborRoleId}
          onLaborRoleChange={setSelectedLaborRoleId}
          onSaleCoefficientsChange={setSelectedSaleCoefficients}
          onRetry={() => setLinesPreviewAttempt((attempt) => attempt + 1)}
        />
      ) : null}

      <div className="flex items-center justify-between">
        {onBack ? (
          <button type="button" className={cn(buttonVariants({ variant: "outline", size: "md" }))} onClick={onBack}>
            Retour
          </button>
        ) : (
          <div />
        )}
        <button
          type="button"
          className={buttonVariants({ variant: "primary", size: "lg" })}
          disabled={
            isLoading ||
            !validation?.is_valid ||
            isStructureLoading ||
            structureValidationError !== null ||
            isLinesPreviewBlocking
          }
          onClick={() =>
            startTransition(() =>
              onNext({
                rows,
                validation,
                duplicates,
                structurePreview: structurePreview!,
                structurePlan: { decisions: structureDecisions },
                ...(resolvedLaborRoleId === undefined ? {} : { laborRoleId: resolvedLaborRoleId }),
                ...(resolvedSaleCoefficients === undefined ? {} : { saleCoefficients: resolvedSaleCoefficients }),
              }),
            )
          }
        >
          <span className="flex items-center gap-2">
            Suivant : Confirmation
            <ArrowRightIcon aria-hidden="true" size={16} />
          </span>
        </button>
      </div>
    </div>
  );
}
