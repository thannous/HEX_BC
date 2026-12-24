"use client";

import { useRef, useState } from "react";

import { ImportHistoryFilters } from "@/components/imports/ImportHistoryFilters";
import { ImportHistoryTable } from "@/components/imports/ImportHistoryTable";
import { ImportWizardFileStageSection } from "@/components/imports/ImportWizardFileStageSection";
import { ImportSuccessCta } from "@/components/imports/ImportSuccessCta";
import {
  filterImports,
  type StatusFilter,
} from "@/components/imports/importWizardHistory";
import { useImportWizardFileStage } from "@/components/imports/useImportWizardFileStage";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { RegisterCard } from "@/components/ui/register-card";
import { useImportFlow } from "@/hooks/useImportFlow";
import { ChevronDownIcon, ClockIcon, RotateCwIcon } from "lucide-react";

export function ImportWizard() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [copiedImportId, setCopiedImportId] = useState<string | null>(null);
  const [dismissedSuccess, setDismissedSuccess] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const {
    imports,
    isLoadingImports,
    isRefreshing,
    isSubmitting,
    loadError,
    submitError,
    pastHeadingsNotice,
    lastImportId,
    importFile,
    importReviewedPdfFile,
    reviewTabularPdfFile,
    refreshImports,
  } = useImportFlow();

  const {
    approvedPdfTables,
    clearSelectedFile,
    detectedHeaderRow,
    detectedHeaders,
    fileStage,
    formatError,
    handleFileSelection,
    handleFormSubmit,
    handleHeaderRowInputChange,
    handlePdfReviewSubmit,
    handleTogglePdfTable,
    headerRowError,
    headerRowInput,
    pdfReview,
    pdfReviewError,
    selectedFile,
  } = useImportWizardFileStage({
    fileInputRef,
    importFile,
    importReviewedPdfFile,
    isSubmitting,
    onImportStart: () => setDismissedSuccess(false),
    reviewTabularPdfFile,
  });

  async function handleCopyImportId(importId: string) {
    try {
      await navigator.clipboard.writeText(importId);
      setCopiedImportId(importId);
      window.setTimeout(() => {
        setCopiedImportId((current) => (current === importId ? null : current));
      }, 1500);
    } catch {
      // Ignore clipboard errors (permissions / unavailable API)
    }
  }

  const filteredImports = filterImports(imports, statusFilter, historySearch);
  const shouldShowHistory = showHistory || Boolean(loadError);
  const canAccessHistory = imports.length > 0 || Boolean(loadError);

  return (
    <div className="space-y-4">
      {lastImportId && !isSubmitting && !dismissedSuccess ? (
        <>
          {pastHeadingsNotice ? <Alert variant="warning">{pastHeadingsNotice}</Alert> : null}
          <ImportSuccessCta
            importId={lastImportId}
            onDismiss={() => setDismissedSuccess(true)}
          />
        </>
      ) : (
        <ImportWizardFileStageSection
          approvedPdfTables={approvedPdfTables}
          clearSelectedFile={clearSelectedFile}
          detectedHeaderRow={detectedHeaderRow}
          detectedHeaders={detectedHeaders}
          fileInputRef={fileInputRef}
          fileStage={fileStage}
          formatError={formatError}
          handleFileSelection={handleFileSelection}
          handleFormSubmit={handleFormSubmit}
          handleHeaderRowInputChange={handleHeaderRowInputChange}
          handlePdfReviewSubmit={handlePdfReviewSubmit}
          handleTogglePdfTable={handleTogglePdfTable}
          headerRowError={headerRowError}
          headerRowInput={headerRowInput}
          isSubmitting={isSubmitting}
          pdfReview={pdfReview}
          pdfReviewError={pdfReviewError}
          selectedFile={selectedFile}
          submitError={submitError}
        />
      )}

      {canAccessHistory && !shouldShowHistory ? (
        <Button
          variant="outline"
          size="sm"
          aria-expanded={false}
          aria-controls="import-history"
          onClick={() => setShowHistory(true)}
          leftIcon={<ClockIcon aria-hidden="true" strokeWidth={1.5} />}
          rightIcon={<ChevronDownIcon aria-hidden="true" />}
        >
          {imports.length > 0
            ? `Voir l’historique (${imports.length} import${imports.length > 1 ? "s" : ""})`
            : "Voir l’historique"}
        </Button>
      ) : null}

      {shouldShowHistory ? (
        <RegisterCard
          flush
          id="import-history"
          title="Historique"
          actions={(
            <>
              {showHistory ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-expanded
                  aria-controls="import-history"
                  onClick={() => setShowHistory(false)}
                >
                  Masquer
                </Button>
              ) : null}
              <IconButton
                variant="outline"
                size="icon-sm"
                label="Actualiser l’historique"
                onClick={() => void refreshImports()}
                disabled={isLoadingImports || isRefreshing}
                icon={(
                  <RotateCwIcon
                    aria-hidden="true"
                    className={isRefreshing ? "animate-spin motion-reduce:animate-none" : undefined}
                  />
                )}
              />
            </>
          )}
        >
          <ImportHistoryFilters
            historySearch={historySearch}
            onHistorySearchChange={setHistorySearch}
            onStatusFilterChange={setStatusFilter}
            statusFilter={statusFilter}
          />

          {loadError ? (
            <div className="px-6 pt-4">
              <Alert variant="danger">{loadError}</Alert>
            </div>
          ) : null}

          <ImportHistoryTable
            copiedImportId={copiedImportId}
            isLoadingImports={isLoadingImports}
            items={filteredImports}
            onCopyImportId={handleCopyImportId}
          />
        </RegisterCard>
      ) : null}
    </div>
  );
}
