"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  confirmUnifiedImportFlow,
  getUnifiedImportFlowTakeoffCarryOverPreview,
} from "@/app/dashboard/affaires/_actions/import-flow";
import { accepted, actionErrorMessage } from "@/lib/http/action-refusal";
import type { ConfirmUnifiedImportFlowResult } from "@/lib/affaires/import-flow-results";
import type { ColumnMapping } from "@/components/mappings/ColumnMapper";

import { getTakeoffCarryOverPreviewCopy } from "./takeoffPreview";
import type {
  MappingValidation,
  StructureDecision,
  StructurePreviewData,
} from "./types";
import { CheckIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import flowMotion from "@/styles/flow-motion.module.css";

type ConfirmationStepProps = {
  importId: string;
  projectId: string;
  mapping: ColumnMapping;
  validation: MappingValidation | null;
  onBack?: () => void;
  structurePreview: StructurePreviewData | null;
  structurePlan: { decisions: StructureDecision[] };
  laborRoleId?: string | null;
  saleCoefficients?: { fo: number; mo: number };
  onConfirmingChange?: (pending: boolean) => void;
  onReturnToProject?: (result: ConfirmUnifiedImportFlowResult) => void;
  onResultReady?: (result: ConfirmUnifiedImportFlowResult) => void;
  existingPlanCount: number;
  onOpenEstimate: () => void;
  onSuccess: (result: ConfirmUnifiedImportFlowResult) => void;
};

export function ConfirmationStep({
  importId,
  projectId,
  mapping,
  validation,
  onBack,
  onSuccess,
  existingPlanCount,
  onOpenEstimate,
  structurePreview,
  structurePlan,
  laborRoleId,
  saleCoefficients,
  onResultReady,
  onConfirmingChange,
  onReturnToProject,
}: ConfirmationStepProps) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmationResult, setConfirmationResult] =
    useState<ConfirmUnifiedImportFlowResult | null>(null);
  const [carryOverPreview, setCarryOverPreview] = useState<Awaited<
    ReturnType<typeof getUnifiedImportFlowTakeoffCarryOverPreview>
  > | null>(null);
  const [previewSourceVersionId, setPreviewSourceVersionId] = useState<
    string | null | undefined
  >(undefined);
  const [isCarryOverPreviewLoading, setIsCarryOverPreviewLoading] = useState(true);
  const carryOverPreviewRequestIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const requestId = ++carryOverPreviewRequestIdRef.current;

    setIsCarryOverPreviewLoading(true);
    setPreviewSourceVersionId(undefined);

    void getUnifiedImportFlowTakeoffCarryOverPreview({ projectId })
      .then((result) => {
        if (cancelled || carryOverPreviewRequestIdRef.current !== requestId) {
          return;
        }

        setCarryOverPreview(result);
        setPreviewSourceVersionId(result.sourceVersionId);
      })
      .catch(() => {
        if (cancelled || carryOverPreviewRequestIdRef.current !== requestId) {
          return;
        }

        setCarryOverPreview({
          sourceVersionId: null,
          sourceVersionNumber: null,
          state: "unavailable",
          totalJobs: 0,
          acquiredJobs: 0,
          inProgressJobs: 0,
          actionRequiredJobs: 0,
        });
        setPreviewSourceVersionId(undefined);
      })
      .finally(() => {
        if (!cancelled && carryOverPreviewRequestIdRef.current === requestId) {
          setIsCarryOverPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const handleConfirm = useCallback(
    async (createEstimate: boolean) => {
      setIsConfirming(true);
      onConfirmingChange?.(true);
      setConfirmError(null);

      try {
        const result = accepted(await confirmUnifiedImportFlow({
          importId,
          projectId,
          mapping,
          createEstimate,
          previewSourceVersionId,
          structurePlan,
          rowsDigest: structurePreview?.rows_digest ?? "",
          reviewedMappingId: structurePreview?.rows_mapping_id ?? null,
          ...(laborRoleId === undefined ? {} : { laborRoleId }),
          ...(saleCoefficients === undefined ? {} : { saleCoefficients }),
        }));

        // A refusal the member can act on: its French reason and way forward, the confirmation stays open.
        if (result.mode === "refused") {
          setConfirmError(result.message);
          return;
        }
        setConfirmationResult(result);
        onResultReady?.(result);
      } catch (err) {
        setConfirmError(actionErrorMessage(err, "Erreur lors de la confirmation."));
      } finally {
        setIsConfirming(false);
        onConfirmingChange?.(false);
      }
    },
    [importId, laborRoleId, mapping, onConfirmingChange, onResultReady, previewSourceVersionId, projectId, saleCoefficients, structurePlan,
      structurePreview],
  );

  const carryOverPreviewCopy =
    carryOverPreview !== null ? getTakeoffCarryOverPreviewCopy(carryOverPreview) : null;
  const selectedSectionCount = structurePlan.decisions.filter(
    (decision) => decision.kind === "section",
  ).length;

  if (confirmationResult) {
    const isVersionCreated = confirmationResult.mode === "version_created";
    const primaryCount = isVersionCreated
      ? confirmationResult.stats.insertedRows
      : confirmationResult.stats.validRows;
    const rejectedCount = confirmationResult.stats.invalidRows;
    const ignoredCount = confirmationResult.stats.ignoredRows ?? 0;

    const { lineSummary, versionNumber } = confirmationResult;
    const canOpenEstimate = isVersionCreated && confirmationResult.redirectTo && existingPlanCount > 0;
    const versionLabel = versionNumber ? `V${versionNumber}` : "le chiffrage";
    return (
      <div data-slot="card" className="space-y-4 rounded-card border border-success/30 bg-surface p-card shadow-card" role="status">
        <div className={cn("flex items-start gap-2", flowMotion.successHeader)}>
          <CheckIcon strokeWidth="2.5" aria-hidden="true" size={18} className="text-success" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              {isVersionCreated ? "Devis créé" : "Colonnes enregistrées"}
            </h3>
            <p className="mt-1 text-sm text-foreground-secondary">
              {versionNumber && `V${versionNumber} · `}{primaryCount} ligne{primaryCount > 1 ? "s" : ""}
              {lineSummary && ` · ${lineSummary.positiveQuantities} quantité${lineSummary.positiveQuantities > 1 ? "s importées" : " importée"}`}
              {lineSummary && lineSummary.missingPrices > 0 && ` · ${lineSummary.missingPrices} prix à compléter`}
              {confirmationResult.stats.insertedSections > 0 && ` · ${confirmationResult.stats.insertedSections} titre(s)`}
              {ignoredCount > 0 && ` · ${ignoredCount} ligne(s) ignorée(s)`}
            </p>
            {rejectedCount > 0 && <p className="text-sm text-warning">{rejectedCount} ligne(s) rejetée(s)</p>}
            {lineSummary && lineSummary.withoutQuantity > 0 && (
              <p className="text-sm text-warning">{lineSummary.withoutQuantity} ligne(s) à quantité nulle · vérifier le bordereau.</p>
            )}
            {canOpenEstimate && <p className="mt-2 text-sm">{existingPlanCount} plan{existingPlanCount > 1 ? "s" : ""} au dossier · aucun nouveau dépôt nécessaire.</p>}
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={buttonVariants({ variant: canOpenEstimate ? "outline" : "primary", size: "md" })}
            onClick={() => onSuccess(confirmationResult)}>
            {canOpenEstimate ? "Ajouter un autre plan" : "Continuer"}
          </button>
          {onReturnToProject && isVersionCreated && (
            <Button variant="outline" size="md" onClick={() => onReturnToProject(confirmationResult)}>
              Retour à l’affaire
            </Button>
          )}
          {canOpenEstimate && (
            <Button type="button" variant="primary" size="md" onClick={onOpenEstimate}>
              Ouvrir {versionLabel}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div data-slot="card" className="space-y-4 rounded-card border border-border bg-surface p-card shadow-card">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Créer une nouvelle version du devis</h3>
        <p className="mt-1 text-sm text-foreground-secondary">
          {carryOverPreview?.sourceVersionNumber
            ? `La V${carryOverPreview.sourceVersionNumber} reste disponible, même si elle est vide. `
            : "Les versions existantes sont conservées. "}
          Vous pouvez aussi enregistrer les colonnes seules et revenir à l’affaire.
        </p>
      </div>
      {structurePreview && (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Structure source</p>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <div><span>Lignes lues</span> <strong>{structurePreview.summary.total_rows}</strong></div>
            {selectedSectionCount > 0 && <div><span>Sections retenues</span> <strong>{selectedSectionCount}</strong></div>}
            {structurePreview.summary.not_priced_rows > 0 && (
              <div><span>Lignes « Non chiffrée »</span> <strong>{structurePreview.summary.not_priced_rows}</strong></div>
            )}
            {structurePreview.summary.zero_price_rows > 0 && (
              <div><span>Lignes sans prix source</span> <strong>{structurePreview.summary.zero_price_rows}</strong></div>
            )}
            {structurePreview.summary.ignored_footer_rows > 0 && (
              <div><span>Pied de tableau ignoré</span> <strong>{structurePreview.summary.ignored_footer_rows}</strong></div>
            )}
          </div>
        </div>
      )}
      {saleCoefficients && (
        <p className="text-sm text-foreground-secondary">
          Coefficients retenus · fournitures × {saleCoefficients.fo.toLocaleString("fr-FR", { maximumFractionDigits: 4 })} · main-d’œuvre × {saleCoefficients.mo.toLocaleString("fr-FR", { maximumFractionDigits: 4 })}
        </p>
      )}
      <div>
        {isCarryOverPreviewLoading ? (
          <div className="rounded-card border border-border bg-surface-subtle px-4 py-4 text-sm text-muted-foreground">
            Vérification des métrés…
          </div>
        ) : carryOverPreview && (carryOverPreview.totalJobs > 0 || carryOverPreview.state === "unavailable") ? (
          <div
            className={`rounded-card border px-4 py-4 ${carryOverPreviewCopy?.toneClassName ?? ""}`}
          >
            <p className="text-micro uppercase tracking-wide text-muted-foreground">
              Reprise du métré
            </p>
            <p className="mt-1 text-sm font-semibold text-foreground">
              {carryOverPreviewCopy?.title}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {carryOverPreviewCopy?.description}
            </p>
            {carryOverPreview.totalJobs > 0 && <div className="mt-4 grid gap-2 sm:grid-cols-3">
              <div className="rounded-control border border-surface/60 bg-surface/70 px-4 py-2">
                <p className="text-micro uppercase tracking-wide text-muted-foreground">
                  Acquis
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {carryOverPreview.acquiredJobs}
                </p>
              </div>
              <div className="rounded-control border border-surface/60 bg-surface/70 px-4 py-2">
                <p className="text-micro uppercase tracking-wide text-muted-foreground">
                  En cours
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {carryOverPreview.inProgressJobs}
                </p>
              </div>
              <div className="rounded-control border border-surface/60 bg-surface/70 px-4 py-2">
                <p className="text-micro uppercase tracking-wide text-muted-foreground">
                  À relancer
                </p>
                <p className="mt-1 text-lg font-semibold text-foreground">
                  {carryOverPreview.actionRequiredJobs}
                </p>
              </div>
            </div>}
          </div>
        ) : null}
      </div>

      {confirmError && (
        <Alert variant="danger" className="mt-4">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-danger">
            <span>{confirmError}</span>
            <Button
              variant="link"
              size="sm"
              className="text-danger"
              onClick={() => setConfirmError(null)}
            >
              Réessayer
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-4">
        {onBack && (
          <button
            type="button"
            className={cn(buttonVariants({ variant: "outline", size: "md" }))}
            disabled={isConfirming}
            onClick={onBack}
          >
            Retour
          </button>
        )}
        <div className="flex flex-1 flex-wrap justify-end gap-4">
          <button
            type="button"
            className={cn(buttonVariants({ variant: "outline", size: "lg" }))}
            disabled={isConfirming}
            onClick={() => void handleConfirm(false)}
          >
            Enregistrer les colonnes seules
          </button>
          <button
            type="button"
            className={buttonVariants({ variant: "primary", size: "lg" })}
            disabled={isConfirming || isCarryOverPreviewLoading || !validation?.is_valid}
            onClick={() => void handleConfirm(true)}
          >
            {isConfirming ? (
              <span className="flex items-center gap-2">
                <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-on-dark/30 border-t-on-dark" />
                Création…
              </span>
            ) : isCarryOverPreviewLoading ? (
              "Vérification des métrés…"
            ) : (
              "Créer le chiffrage"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
