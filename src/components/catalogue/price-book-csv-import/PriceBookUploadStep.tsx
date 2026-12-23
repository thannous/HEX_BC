"use client";

import type { RefObject } from "react";

import { LoadingState } from "@/components/layout/loading-state";
import { ColumnMapper } from "@/components/mappings/ColumnMapper";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import { StepsBar } from "@/components/ui/steps-bar";
import { pluralCount } from "@/lib/text/plural";
import { cn } from "@/lib/utils";
import type { PriceBookColumnMapping, PriceBookProfile } from "@/lib/catalogue/csv-import";
import type { PriceBookValidationProgress } from "@/lib/catalogue/csv-import";

import type { PriceBookLookupsStatus } from "@/components/catalogue/price-book-csv-import/types";
import {
  ACCEPTED_FILE_TYPES,
  getProfileLabel,
  getProgressLabel,
  GUIDE_STEPS,
  TARGET_FIELDS,
} from "@/components/catalogue/price-book-csv-import/utils";

type PriceBookUploadStepProps = {
  fileInputRef: RefObject<HTMLInputElement | null>;
  selectedFile: File | null;
  detectedProfile: PriceBookProfile | null;
  currentStep: number;
  showProgress: boolean;
  progress: PriceBookValidationProgress | null;
  hasRows: boolean;
  rowsCount: number;
  autoMappedCount: number;
  sourceColumns: string[];
  mapping: PriceBookColumnMapping;
  canValidate: boolean;
  isBusy: boolean;
  isParsing: boolean;
  isValidating: boolean;
  lookupsStatus: PriceBookLookupsStatus;
  onRetryLookups?: () => void;
  onFileChange: (file: File | null) => void;
  onAnalyzeFile: () => Promise<void>;
  onClearSelection: () => void;
  onMappingChange: (nextMapping: PriceBookColumnMapping) => void;
  onRefreshPreview: () => Promise<void>;
  onDownloadCsvTemplate: () => void;
};

export function PriceBookUploadStep({
  fileInputRef,
  selectedFile,
  detectedProfile,
  currentStep,
  showProgress,
  progress,
  hasRows,
  rowsCount,
  autoMappedCount,
  sourceColumns,
  mapping,
  canValidate,
  isBusy,
  isParsing,
  isValidating,
  lookupsStatus,
  onRetryLookups,
  onFileChange,
  onAnalyzeFile,
  onClearSelection,
  onMappingChange,
  onRefreshPreview,
  onDownloadCsvTemplate,
}: Readonly<PriceBookUploadStepProps>) {
  return (
    <>
      <StepsBar
        label="Étapes de l’import"
        steps={GUIDE_STEPS.map((title, index) => ({
          id: title,
          title,
          state: index + 1 < currentStep ? "done" as const : index + 1 === currentStep ? "current" as const : "upcoming" as const,
        }))}
      />

      <div>
        <h3 className="text-sm font-semibold text-foreground">Charger le CSV</h3>
        <div className="mt-4 flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-col gap-2">
            <FieldLabel htmlFor="price-book-csv-input">Fichier CSV</FieldLabel>
            <FilePicker
              ref={fileInputRef}
              id="price-book-csv-input"
              accept={ACCEPTED_FILE_TYPES}
              file={selectedFile}
              onFile={(file) => onFileChange(file)}
              disabled={isBusy}
            />
          </div>

          <Button
            variant={currentStep > 1 ? "outline" : "primary"}
            size="md"
            onClick={() => void onAnalyzeFile()}
            disabled={!selectedFile || isBusy || lookupsStatus !== "ready"}
            loading={isParsing}
          >
            Analyser
          </Button>

          <Button
            variant="ghost"
            size="md"
            onClick={onClearSelection}
            disabled={!selectedFile || isBusy}
          >
            Vider
          </Button>
        </div>

        {lookupsStatus === "loading" ? (
          <LoadingState
            label="Chargement des référentiels pour l’import…"
            className="mt-2 justify-start py-0 text-xs"
          />
        ) : null}

        {lookupsStatus === "error" ? (
          <Alert variant="danger" className="mt-4">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-danger">
              <span>
                Impossible de charger les fournisseurs et produits existants. L’analyse attend leur chargement.
              </span>
              {onRetryLookups ? (
                <Button variant="link" size="sm" className="text-danger" onClick={onRetryLookups}>
                  Réessayer
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          {detectedProfile ? (
            <Badge variant="brand" size="sm">
              {getProfileLabel(detectedProfile)}
            </Badge>
          ) : null}
          <Button variant="link" size="xs" className="text-xs underline" onClick={onDownloadCsvTemplate}>
            Télécharger un modèle CSV
          </Button>
        </div>
      </div>

      {showProgress ? (
        <div className="border-t border-border-subtle pt-4" role="status">
          <div className="flex flex-wrap items-center justify-between gap-4 text-sm">
            <span className="font-medium text-foreground">
              {isParsing ? "Analyse du fichier en cours…" : "Validation des lignes en cours…"}
            </span>
            <span className="text-muted-foreground">
              {isParsing ? "Préparation…" : getProgressLabel(progress)}
            </span>
          </div>

          <div className="mt-4 h-2 w-full rounded-full bg-muted">
            <div
              className={cn(
                "h-2 rounded-full bg-primary",
                isParsing && "animate-pulse motion-reduce:animate-none"
              )}
              style={{ width: isParsing ? "100%" : `${progress?.percentage ?? 0}%` }}
            />
          </div>
        </div>
      ) : null}

      {hasRows ? (
        <div className="border-t border-border-subtle pt-4">
          <h3 className="text-sm font-semibold text-foreground">Colonnes</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {pluralCount(rowsCount, "ligne")} · {pluralCount(autoMappedCount, "colonne associée", "colonnes associées")}
          </p>

          <div className="mt-4">
            <ColumnMapper
              sourceColumns={sourceColumns}
              mapping={mapping}
              targetFields={TARGET_FIELDS}
              disabled={isBusy}
              onChange={(nextMapping) => {
                onMappingChange(nextMapping as PriceBookColumnMapping);
              }}
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="md"
              onClick={() => void onRefreshPreview()}
              disabled={!canValidate || isBusy || lookupsStatus !== "ready"}
              loading={isValidating}
            >
              Mettre à jour l’aperçu
            </Button>
            <span className="text-xs text-muted-foreground">
              Champs requis : Fournisseur, Prix unitaire, et Référence ou Désignation produit.
            </span>
          </div>
        </div>
      ) : null}
    </>
  );
}
