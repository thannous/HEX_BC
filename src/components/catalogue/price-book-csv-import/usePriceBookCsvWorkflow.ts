"use client";

import { useCallback, useMemo, useRef, useState } from "react";

import { fetchApi } from "@/components/catalogue/api";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { useFileParser, type ParsedImportRow } from "@/hooks/useFileParser";
import {
  detectPriceBookProfile,
  extractPriceBookSourceColumns,
  hasMinimumPriceBookMapping,
  suggestPriceBookColumnMappingForProfile,
  validatePriceBookRows,
  type PriceBookColumnMapping,
  type PriceBookLookups,
  type PriceBookProfile,
  type PriceBookValidationResult,
} from "@/lib/catalogue/csv-import";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { restoreNeutralizedText } from "@/lib/catalogue/mergeone-workbook-format";
import { priceCorrectionsCsv } from "@/lib/catalogue/price-corrections-csv";
import type { PastHeadings } from "@/lib/text/delimited";
import { pluralCount } from "@/lib/text/plural";

import type {
  BulkCreatePricesResponse,
  CreateMissingResponse,
  ImportSummary,
  PriceBookCsvImportProps,
  ResolveImportResponse,
  UsePriceBookCsvWorkflowResult,
} from "@/components/catalogue/price-book-csv-import/types";
import {
  ATOMIC_BULK_BATCH_SIZE,
  applySupplierResolutions,
  buildUniqueValues,
  createCanonicalPriceImport,
  downloadBlob,
  isCsvFile,
  resolveCurrentStep,
} from "@/components/catalogue/price-book-csv-import/utils";

export function usePriceBookCsvWorkflow({
  onImported,
  onLookupsUpdated,
  lookups,
  lookupsStatus = "ready",
}: PriceBookCsvImportProps): UsePriceBookCsvWorkflowResult {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { parseFile } = useFileParser();
  const confirm = useConfirm();

  const [selectedFile, setSelectedFileState] = useState<File | null>(null);
  const [rows, setRows] = useState<ParsedImportRow[]>([]);
  const [rowLineNumbers, setRowLineNumbers] = useState<number[]>([]);
  const resolvedProducts = useRef(new Map<string, string>());
  const pastHeadings = useRef<PastHeadings | undefined>(undefined);
  const [sourceColumns, setSourceColumns] = useState<string[]>([]);
  const [mapping, setMappingState] = useState<PriceBookColumnMapping>({});
  const [validation, setValidation] = useState<PriceBookValidationResult | null>(null);
  const [detectedProfile, setDetectedProfile] = useState<PriceBookProfile | null>(null);
  const [detectedEncoding, setDetectedEncoding] = useState<string | null>(null);
  const [sourceImportId, setSourceImportId] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);

  const [isParsing, setIsParsing] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [isCreatingMissing, setIsCreatingMissing] = useState(false);

  const [progress, setProgress] = useState<UsePriceBookCsvWorkflowResult["progress"]>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const hasRows = rows.length > 0;
  const canValidate = hasRows && hasMinimumPriceBookMapping(mapping);
  const canSubmit =
    !!validation &&
    validation.acceptedRows > 0 &&
    !!sourceImportId &&
    !isParsing &&
    !isValidating &&
    !isSubmitting;
  const showProgress = isParsing || isValidating;
  const canShowSummary = validation !== null && !isValidating;
  const currentStep = resolveCurrentStep({
    hasRows,
    hasValidation: validation !== null,
    canSubmit,
  });

  const unknownSuppliers = useMemo(() => {
    if (!validation) return [];
    return buildUniqueValues(
      validation.rejectedRows
        .filter((row) => row.issues.some((issue) => issue.code === "SUPPLIER_UNKNOWN"))
        .map((row) => row.rawSupplier)
    );
  }, [validation]);

  const unknownProducts = useMemo(() => {
    if (!validation) return [];
    return buildUniqueValues(
      validation.rejectedRows
        .filter(
          (row) =>
            row.errorCode === "PRODUCT_UNKNOWN" ||
            row.issues.some((issue) => issue.code === "PRODUCT_UNKNOWN")
        )
        .map((row) => row.rawProduct)
    );
  }, [validation]);

  const actionState = useMemo(
    () => ({
      isBusy: isParsing || isValidating || isSubmitting || isResolving || isCreatingMissing,
      isParsing,
      isValidating,
      isSubmitting,
      isResolving,
      isCreatingMissing,
      lookupsStatus,
    }),
    [isCreatingMissing, isParsing, isResolving, isSubmitting, isValidating, lookupsStatus]
  );

  const resetWorkflowState = useCallback(() => {
    resolvedProducts.current.clear();
    setRows([]);
    setRowLineNumbers([]);
    setSourceColumns([]);
    setMappingState({});
    setValidation(null);
    setProgress(null);
    setSuccess(null);
    setDetectedProfile(null);
    setDetectedEncoding(null);
    setSourceImportId(null);
    setImportSummary(null);
  }, []);

  const clearNativeFileInput = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const setSelectedFile = useCallback(
    (file: File | null) => {
      setSelectedFileState(file);
      resetWorkflowState();
      setError(null);
    },
    [resetWorkflowState]
  );

  const clearSelection = useCallback(() => {
    setSelectedFileState(null);
    clearNativeFileInput();
    resetWorkflowState();
    setError(null);
  }, [clearNativeFileInput, resetWorkflowState]);

  const runValidation = useCallback(
    async (
      nextRows: ParsedImportRow[],
      nextMapping: PriceBookColumnMapping,
      nextProfile: PriceBookProfile,
      nextRowLineNumbers?: number[],
      nextLookups?: PriceBookLookups,
      nextSourceImportId?: string | null
    ) => {
      if (nextRows.length === 0) {
        setValidation(null);
        return;
      }

      setIsValidating(true);
      setProgress(null);

      try {
        const result = await validatePriceBookRows(nextRows, nextMapping, {
          profile: nextProfile,
          autoFillSingleSupplier: true,
          previewLimit: 10,
          chunkSize: 200,
          rowLineNumbers: nextRowLineNumbers,
          pastHeadings: pastHeadings.current,
          resolvedProducts: resolvedProducts.current,
          lookups: nextLookups ?? lookups,
          sourceImportId: nextSourceImportId ?? sourceImportId,
          onProgress: (nextProgress) => {
            setProgress(nextProgress);
          },
        });

        setValidation(result);
      } finally {
        setIsValidating(false);
      }
    },
    [lookups, sourceImportId]
  );

  const analyzeFile = useCallback(async () => {
    if (!selectedFile) {
      setError("Sélectionnez un fichier CSV.");
      return;
    }

    if (!isCsvFile(selectedFile)) {
      setError("Seuls les fichiers CSV sont pris en charge pour cet import.");
      return;
    }

    setIsParsing(true);
    setError(null);
    setSuccess(null);
    setProgress(null);
    setValidation(null);
    setImportSummary(null);

    try {
      const parsed = await parseFile(selectedFile);
      if (parsed.parser !== "csv") {
        throw new Error("Le format détecté n’est pas CSV.");
      }

      // The corrections exported below can be loaded again: their text cells come back as the file wrote them.
      const nextRows = parsed.rows.map((row): ParsedImportRow => Object.fromEntries(Object.entries(row)
        .map(([column, value]) => [column, typeof value === "string" ? restoreNeutralizedText(value) : value])));
      if (nextRows.length === 0) {
        throw new Error("Le fichier CSV ne contient aucune ligne de données.");
      }

      const nextRowLineNumbers = parsed.rowLineNumbers;
      resolvedProducts.current.clear();
      pastHeadings.current = parsed.pastHeadings;
      const nextSourceColumns = extractPriceBookSourceColumns(nextRows);
      if (nextSourceColumns.length === 0) {
        throw new Error("Aucune colonne exploitable n'a été détectée.");
      }

      const importRecord = sourceImportId
        ? { id: sourceImportId, filename: selectedFile.name, project_id: null }
        : await createCanonicalPriceImport(selectedFile);

      const nextProfile = detectPriceBookProfile(nextSourceColumns);
      const nextMapping = suggestPriceBookColumnMappingForProfile(nextSourceColumns, nextProfile);

      setRows(nextRows);
      setRowLineNumbers(nextRowLineNumbers ?? []);
      setSourceColumns(nextSourceColumns);
      setDetectedProfile(nextProfile);
      setDetectedEncoding(parsed.detectedEncoding ?? null);
      setSourceImportId(importRecord.id);
      setMappingState(nextMapping);

      await runValidation(
        nextRows,
        nextMapping,
        nextProfile,
        nextRowLineNumbers,
        undefined,
        importRecord.id
      );
    } catch (parseError) {
      setError(userErrorMessage(parseError, "Impossible d'analyser le fichier CSV."));
    } finally {
      setIsParsing(false);
    }
  }, [parseFile, runValidation, selectedFile, sourceImportId]);

  const refreshPreview = useCallback(async () => {
    if (!canValidate) {
      setError(
        "Associez au moins le fournisseur, le prix unitaire et la référence ou la désignation."
      );
      return;
    }

    if (!detectedProfile) {
      setError("Le format du fichier n’a pas été reconnu.");
      return;
    }

    if (!sourceImportId) {
      setError("Le fichier n’est pas encore enregistré. Relancez l’analyse.");
      return;
    }

    setError(null);
    await runValidation(rows, mapping, detectedProfile, rowLineNumbers);
  }, [canValidate, detectedProfile, mapping, rowLineNumbers, rows, runValidation, sourceImportId]);

  const resolveAutomatically = useCallback(async () => {
    if (!validation || !detectedProfile) return;
    if (unknownSuppliers.length === 0 && unknownProducts.length === 0) {
      setError("Aucun fournisseur ou produit inconnu à résoudre.");
      return;
    }

    setIsResolving(true);
    setError(null);

    try {
      const result = await fetchApi<ResolveImportResponse>("/api/prices/import/resolve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          unknownSuppliers,
          unknownProducts,
        }),
      });

      const supplierReplacements = new Map<string, string>();
      const productReplacements = new Map<string, string>();

      const productIds = new Set(lookups.products.map(product => product.id));
      result.suggestions.forEach((suggestion) => {
        const bestMatch = suggestion.matches[0];
        if (!bestMatch || bestMatch.confidence < 0.75 || suggestion.matches[1]?.confidence === bestMatch.confidence) return;

        if (suggestion.type === "supplier") {
          supplierReplacements.set(suggestion.input, bestMatch.value);
        } else if (productIds.has(bestMatch.id) && unknownProducts.includes(suggestion.input)) {
          productReplacements.set(suggestion.input, bestMatch.id);
        }
      });

      if (supplierReplacements.size === 0 && productReplacements.size === 0) {
        setError("Aucune résolution automatique fiable n’a été trouvée.");
        return;
      }

      productReplacements.forEach((id, text) => resolvedProducts.current.set(text, id));
      const nextRows = applySupplierResolutions({
        rows,
        detectedProfile,
        mapping,
        supplierReplacements,
      });

      setRows(nextRows);
      await runValidation(nextRows, mapping, detectedProfile, rowLineNumbers);
      setSuccess("Résolution automatique appliquée.");
    } catch (resolveError) {
      setError(userErrorMessage(resolveError, "Impossible de résoudre automatiquement les inconnus."));
    } finally {
      setIsResolving(false);
    }
  }, [
    detectedProfile,
    lookups.products,
    mapping,
    rowLineNumbers,
    rows,
    runValidation,
    unknownProducts,
    unknownSuppliers,
    validation,
  ]);

  const createMissing = useCallback(async () => {
    if (!validation || !detectedProfile) return;
    if (unknownSuppliers.length === 0 && unknownProducts.length === 0) {
      setError("Aucun élément manquant à créer.");
      return;
    }

    const suppliersCount = unknownSuppliers.length;
    const productsCount = unknownProducts.length;
    const shouldCreate = await confirm({
      title: `Créer ${[
        suppliersCount > 0 && pluralCount(suppliersCount, "fournisseur"),
        productsCount > 0 && pluralCount(productsCount, "produit"),
      ].filter(Boolean).join(" et ")} ?`,
      description:
        "Ils seront créés au catalogue, puis le fichier sera vérifié à nouveau.",
      confirmLabel: "Créer",
    });

    if (!shouldCreate) {
      return;
    }

    setIsCreatingMissing(true);
    setError(null);

    try {
      const result = await fetchApi<CreateMissingResponse>("/api/prices/import/create-missing", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          suppliersToCreate: unknownSuppliers,
          productsToCreate: unknownProducts,
        }),
      });

      const refreshedLookups = await onLookupsUpdated?.();
      await runValidation(
        rows,
        mapping,
        detectedProfile,
        rowLineNumbers,
        refreshedLookups ?? undefined
      );

      setSuccess(
        `Création assistée terminée : ${pluralCount(result.createdSuppliers.length, "fournisseur")}, ${pluralCount(result.createdProducts.length, "produit")}.`
      );
    } catch (createError) {
      setError(userErrorMessage(createError, "Impossible de créer les éléments manquants.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      setIsCreatingMissing(false);
    }
  }, [
    confirm,
    detectedProfile,
    mapping,
    onLookupsUpdated,
    rowLineNumbers,
    rows,
    runValidation,
    unknownProducts,
    unknownSuppliers,
    validation,
  ]);

  const submitImport = useCallback(async () => {
    if (!validation || validation.acceptedRows === 0) {
      setError("Aucune ligne valide à importer.");
      return;
    }

    if (!sourceImportId) {
      setError("Le fichier n’est pas encore enregistré. Relancez l’analyse.");
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await fetchApi<BulkCreatePricesResponse>("/api/prices", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "bulk-create-atomic",
          items: validation.acceptedItems,
          batch_size: ATOMIC_BULK_BATCH_SIZE,
        }),
      });

      const duplicatesSkipped = Math.max(validation.acceptedRows - result.created_count, 0);

      setImportSummary({
        imported: result.created_count,
        duplicatesSkipped,
      });

      await onImported();
    } catch (submitError) {
      setError(userErrorMessage(submitError, "Impossible d'importer les lignes valides.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      setIsSubmitting(false);
    }
  }, [onImported, sourceImportId, validation]);

  const downloadCorrectionsCsv = useCallback(() => {
    if (!validation || validation.rejectedRows.length === 0) {
      return;
    }

    downloadBlob(
      priceCorrectionsCsv(validation.rejectedRows),
      "prix_import_corrections.csv",
      "text/csv;charset=utf-8"
    );
  }, [validation]);

  const downloadCsvTemplate = useCallback(() => {
    const lines = [
      "fournisseur;reference_produit;prix_unitaire;devise",
      "CEDEO;TUBE-INOX-28;12.50;EUR",
      "ARCUS;CABLE-3G1.5;8.00;EUR",
    ];

    downloadBlob(
      `${lines.join("\n")}\n`,
      "modèle_prix_fournisseurs.csv",
      "text/csv;charset=utf-8"
    );
  }, []);

  return {
    fileInputRef,
    selectedFile,
    rows,
    sourceColumns,
    mapping,
    validation,
    detectedProfile,
    detectedEncoding,
    sourceImportId,
    importSummary,
    progress,
    error,
    success,
    hasRows,
    canValidate,
    canSubmit,
    showProgress,
    canShowSummary,
    currentStep,
    unknownSuppliers,
    unknownProducts,
    actionState,
    setSelectedFile,
    setMapping: nextMapping => {
      resolvedProducts.current.clear();
      setValidation(null);
      setSuccess(null);
      setMappingState(nextMapping);
    },
    analyzeFile,
    refreshPreview,
    resolveAutomatically,
    createMissing,
    submitImport,
    clearSelection,
    downloadCorrectionsCsv,
    downloadCsvTemplate,
  };
}
