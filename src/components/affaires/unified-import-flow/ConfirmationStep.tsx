"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  confirmUnifiedImportFlow,
  getUnifiedImportFlowTakeoffCarryOverPreview,
} from "@/app/dashboard/affaires/_actions/import-flow";
import { accepted } from "@/lib/http/action-refusal";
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
import { LoadingState } from "@/components/layout/loading-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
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
  const carryOverTitleId = useId();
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
        setConfirmError(userErrorMessage(err, "Erreur lors de la confirmation."));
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
      <div data-slot="card" className="space-y-4 rounded-card border border-success/30 bg-surface p-card" role="status">
        <div className={cn("flex items-start gap-2", flowMotion.successHeader)}>
          <CheckIcon strokeWidth="2.5" aria-hidden="true" size={18} className="text-success" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              {isVersionCreated ? "Devis créé" : "Colonnes enregistrées"}
            </h3>
            <p className="mt-1 text-sm text-foreground-secondary">
              {versionNumber && `V${versionNumber} - `}{plural(primaryCount, "ligne")}
              {lineSummary && ` - ${lineSummary.positiveQuantities} quantité${lineSummary.positiveQuantities > 1 ? "s importées" : " importée"}`}
              {lineSummary && lineSummary.missingPrices > 0 && ` - ${lineSummary.missingPrices} prix à compléter`}
              {confirmationResult.stats.insertedSections > 0 && ` - ${plural(confirmationResult.stats.insertedSections, "titre")}`}
              {ignoredCount > 0 && ` - ${plural(ignoredCount, "ligne ignorée", "lignes ignorées")}`}
            </p>
            {rejectedCount > 0 && <p className="text-sm text-warning">{plural(rejectedCount, "ligne rejetée", "lignes rejetées")}</p>}
            {lineSummary && lineSummary.withoutQuantity > 0 && (
              <p className="text-sm text-warning">{plural(lineSummary.withoutQuantity, "ligne")} à quantité nulle - vérifier le bordereau.</p>
            )}
            {canOpenEstimate && <p className="mt-2 text-sm">{plural(existingPlanCount, "plan")} au dossier</p>}
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={buttonVariants({ variant: canOpenEstimate ? "outline" : "primary", size: "md" })}
            onClick={() => onSuccess(confirmationResult)}>
            {canOpenEstimate ? "Ajouter un autre plan" : "Continuer"}
          </button>
          {onReturnToProject && isVersionCreated && (
            <Button variant="outline" size="md" onClick={() => onReturnToProject(confirmationResult)}>
              Retour à l&apos;affaire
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
    <div data-slot="card" className="space-y-4 rounded-card border border-border bg-surface p-card">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Créer une nouvelle version du devis</h3>
        <p className="mt-1 text-sm text-foreground-secondary">
          {carryOverPreview?.sourceVersionNumber
            ? `La V${carryOverPreview.sourceVersionNumber} est conservée.`
            : "Les versions existantes sont conservées."}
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
          Coefficients retenus - fournitures × {saleCoefficients.fo.toLocaleString("fr-FR", { maximumFractionDigits: 4 })} - main-d&apos;œuvre × {saleCoefficients.mo.toLocaleString("fr-FR", { maximumFractionDigits: 4 })}
        </p>
      )}
      <div>
        {isCarryOverPreviewLoading ? (
          <LoadingState className="justify-start py-2" label="Vérification des métrés…" />
        ) : carryOverPreview && (carryOverPreview.totalJobs > 0 || carryOverPreview.state === "unavailable") ? (
          <section aria-labelledby={carryOverTitleId} className="space-y-2">
            {carryOverPreview.state === "unavailable" ? (
              <Alert variant="warning">
                <AlertTitle id={carryOverTitleId}>{carryOverPreviewCopy?.title}</AlertTitle>
                <AlertDescription>{carryOverPreviewCopy?.description}</AlertDescription>
              </Alert>
            ) : (
              <>
                <h3 id={carryOverTitleId} className="text-sm font-semibold text-foreground">{carryOverPreviewCopy?.title}</h3>
                <p className="text-sm text-muted-foreground">{carryOverPreviewCopy?.description}</p>
              </>
            )}
            {carryOverPreview.totalJobs > 0 && (
              <KeyFigureGrid framed>
                <KeyFigure label="Acquis" value={carryOverPreview.acquiredJobs} />
                <KeyFigure label="En cours" value={carryOverPreview.inProgressJobs} />
                <KeyFigure label="À relancer" value={carryOverPreview.actionRequiredJobs} />
              </KeyFigureGrid>
            )}
          </section>
        ) : null}
      </div>

      {confirmError && (
        <Alert variant="danger" className="mt-4"
          action={<Button variant="outline" size="sm" onClick={() => setConfirmError(null)}>Réessayer</Button>}>
          {confirmError}
        </Alert>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-4">
        {onBack && <Button variant="outline" disabled={isConfirming} onClick={onBack}>Retour</Button>}
        <div className="flex flex-1 flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={isConfirming} onClick={() => void handleConfirm(false)}>
            Enregistrer les colonnes seules
          </Button>
          <Button loading={isConfirming} disabled={isConfirming || isCarryOverPreviewLoading || !validation?.is_valid}
            onClick={() => void handleConfirm(true)}>
            {isConfirming ? "Création…" : isCarryOverPreviewLoading ? "Vérification des métrés…" : "Créer le chiffrage"}
          </Button>
        </div>
      </div>
    </div>
  );
}
