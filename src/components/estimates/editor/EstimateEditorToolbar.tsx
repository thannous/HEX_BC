"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { allows } from "@/lib/auth/role-policy";
import { estimateEditorRights } from "@/lib/estimates/editor-rights";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { ProductionRibbonHeader } from "@/components/dashboard/ProductionRibbon";
import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { ExportDropdown } from "@/components/ExportDropdown";
import { Button } from "@/components/ui/button";
import { isEstimateAiDraftEnabled } from "@/lib/estimates/ai-draft-availability";
import type { EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import type { EstimateExportMode } from "@/lib/estimates/export-client";
import type { Database } from "@/types/database";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import type { EstimateEditorToolbarProps } from "@/hooks/estimate-editor-view-props";
import { AUTOSAVE_MAX_WAIT_MS } from "@/hooks/useEstimateEditorSyncController.types";

const autoSaveDelay = `Envoi automatique des lignes sous ${AUTOSAVE_MAX_WAIT_MS / 1000} s`;

// Rendered inside the "Plus d’actions" menu only: load it when the menu opens.
const SaveAsTemplateButton = dynamic(
  () =>
    import("@/components/estimates/SaveAsTemplateButton").then((module) => ({
      default: module.SaveAsTemplateButton,
    })),
  { ssr: false, loading: () => null }
);

type EstimateStatus = Database["public"]["Enums"]["estimate_status"];

function estimateStatusLabel(status: EstimateStatus) {
  switch (status) {
    case "draft":
      return "Brouillon";
    case "sent":
      return "Envoyée";
    case "accepted":
      return "Acceptée";
    case "archived":
      return "Archivée";
    default:
      return status;
  }
}

function estimateStatusClass(status: EstimateStatus) {
  switch (status) {
    case "draft":
      return "status-badge status-draft";
    case "sent":
      return "status-badge status-sent";
    case "accepted":
      return "status-badge status-accepted";
    case "archived":
      return "status-badge status-archived";
    default:
      return "status-badge status-draft";
  }
}

function formatLastSavedAt(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  }).format(date);
}

type ReviewAction = { onStudy?: () => void; onReview?: () => void; reviewDisabled?: boolean };

type MoreActionsDropdownProps = ReviewAction & {
  /** The server refuses their writes: neither a new PDF nor a saved model is offered; a sent quote's PDF still is. */
  isConsultationOnly: boolean;
  showAutoSaveControls: boolean;
  isAutoSaveEnabled: boolean;
  hasPendingChanges: boolean;
  lastSavedAt: string | null;
  isSaveNowDisabled: boolean;
  onAutoSaveEnabledChange: (enabled: boolean) => void;
  onSaveNow: () => void;
  canSend: boolean;
  canAccept: boolean;
  isStatusActionsDisabled: boolean;
  onSend: () => void;
  onAdvancedSend?: () => void;
  onAccept: () => void;
  onExportExcel: () => void;
  onExportCSV: () => void;
  onOpenExclusions: () => void;
  onExportDpgf: () => void;
  onExportDpgfClient: () => void;
  onExportBdc: () => void;
  onImportDpgfSource: () => void;
  showImportDpgfSource: boolean;
  onOpenVersionZeroDialog?: () => void;
  versionZeroActionLabel: string;
  isVersionZeroActionDisabled: boolean;
  isImportingDpgfSource: boolean;
  isImportDpgfSourceDisabled: boolean;
  isExporting: boolean;
  isExcelExportDisabled: boolean;
  isCsvExportDisabled: boolean;
  isDpgfExportDisabled: boolean;
  isDpgfClientExportDisabled: boolean;
  dpgfClientExportHint: string | null;
  isBdcExportDisabled: boolean;
  activeExportMode: EstimateExportMode | "csv" | null;
  versionId: string;
  versionStatus: EstimateStatus;
  onBeforeGeneratePdf?: () => Promise<boolean>;
  onPdfPrepared?: (data: EstimateEditorData) => void;
  /** A PDF is ready: the send gating is read again (TI-691, « PDF absent »). */
  onPdfReady?: () => void;
  canArchive: boolean;
  onArchive: () => void;
  isArchiveDisabled: boolean;
};

const MORE_ACTIONS_FOCUSABLE =
  "a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * The PDF and "save as template" entries open dialogs portalled outside the
 * panel: interacting with them must not close the menu (which would unmount them).
 */
function isInsideNestedDialog(target: EventTarget | null) {
  return (
    target instanceof Element &&
    target.closest('[role="dialog"], [role="alertdialog"]') !== null
  );
}

/** A press on an open dialog's backdrop lands outside it: keep the menu (and the dialog) mounted. */
function hasOpenNestedDialog() {
  return (
    document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]') !==
    null
  );
}

function MoreActionsDropdown({
  isConsultationOnly,
  showAutoSaveControls,
  isAutoSaveEnabled,
  hasPendingChanges,
  lastSavedAt,
  isSaveNowDisabled,
  onAutoSaveEnabledChange,
  onSaveNow,
  canSend,
  canAccept,
  isStatusActionsDisabled,
  onSend,
  onAdvancedSend,
  onAccept,
  onExportExcel,
  onExportCSV,
  onOpenExclusions,
  onStudy, onReview, reviewDisabled,
  onExportDpgf,
  onExportDpgfClient,
  onExportBdc,
  onImportDpgfSource,
  showImportDpgfSource,
  onOpenVersionZeroDialog,
  versionZeroActionLabel,
  isVersionZeroActionDisabled,
  isImportingDpgfSource,
  isImportDpgfSourceDisabled,
  isExporting,
  isExcelExportDisabled,
  isCsvExportDisabled,
  isDpgfExportDisabled,
  isDpgfClientExportDisabled,
  dpgfClientExportHint,
  isBdcExportDisabled,
  activeExportMode,
  versionId,
  versionStatus,
  onBeforeGeneratePdf,
  onPdfPrepared,
  onPdfReady,
  canArchive,
  onArchive,
  isArchiveDisabled,
}: MoreActionsDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = "estimate-page-toolbar-more-actions-menu";

  useEffect(() => {
    if (!isOpen) return;

    const focusFrame = window.requestAnimationFrame(() => {
      panelRef.current
        ?.querySelector<HTMLElement>(MORE_ACTIONS_FOCUSABLE)
        ?.focus();
    });
    const handlePointerDown = (event: MouseEvent) => {
      if (isInsideNestedDialog(event.target) || hasOpenNestedDialog()) return;
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || isInsideNestedDialog(event.target)) return;
      event.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isOpen]);

  const close = () => setIsOpen(false);
  const menuItemClass =
    "flex w-full items-center gap-4 rounded-control px-4 py-2 text-left text-sm font-medium text-foreground-secondary transition-colors hover:bg-surface-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50";
  const formattedLastSavedAt = formatLastSavedAt(lastSavedAt);

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }

    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(MORE_ACTIONS_FOCUSABLE)
    );
    if (focusable.length === 0) return;

    event.preventDefault();
    const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? focusable.length - 1
          : event.key === "ArrowDown"
            ? (currentIndex + 1 + focusable.length) % focusable.length
            : (currentIndex - 1 + focusable.length) % focusable.length;
    focusable[nextIndex]?.focus();
  };

  return (
    <div
      ref={containerRef}
      className="relative"
      data-testid="estimate-page-toolbar-more-actions"
    >
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="md"
        onClick={() => setIsOpen((open) => !open)}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-controls={panelId}
        aria-label="Plus d'actions"
        data-testid="estimate-page-toolbar-more-actions-button"
      >
        <span className="hidden sm:inline">Plus d’actions</span>
        <span className="sm:hidden">Actions</span>
        <ChevronDownIcon
          className={`transition-transform motion-reduce:transition-none ${isOpen ? "rotate-180" : ""}`}
          aria-hidden="true"
          size={14}
        />
      </Button>

      {isOpen ? (
        <div
          ref={panelRef}
          id={panelId}
          role="menu"
          aria-label="Plus d'actions du chiffrage"
          className="estimate-toolbar-actions-panel absolute right-0 top-full z-50 mt-2 max-h-[min(640px,calc(100vh-100px))] w-64 overflow-y-auto rounded-card border border-border bg-surface p-2 shadow-dropdown"
          data-testid="estimate-page-toolbar-more-actions-menu"
          onKeyDown={handlePanelKeyDown}
        >
          {showAutoSaveControls ? (
            <div role="none">
              <p className="px-4 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Synchronisation
              </p>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={isAutoSaveEnabled}
                aria-label="Sauvegarde automatique"
                className={menuItemClass}
                onClick={() => onAutoSaveEnabledChange(!isAutoSaveEnabled)}
                data-testid="estimate-page-toolbar-autosave-toggle"
              >
                <span className="min-w-0 flex-1">
                  <span className="block">Sauvegarde automatique</span>
                  <span className="block text-xs font-normal text-muted-foreground">
                    {isAutoSaveEnabled ? "Activée" : "Désactivée"}
                  </span>
                </span>
                <span
                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                    isAutoSaveEnabled
                      ? "bg-primary"
                      : "bg-border-strong"
                  }`}
                  aria-hidden="true"
                >
                  <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
                      isAutoSaveEnabled ? "translate-x-[18px]" : "translate-x-0.5"
                    }`}
                  />
                </span>
              </button>
              <p className="px-4 pb-1 text-xs leading-reading text-muted-foreground">
                {isAutoSaveEnabled
                  ? `${autoSaveDelay}. Enregistrez les paramètres manuellement.`
                  : "Les modifications restent en attente jusqu’à une sauvegarde manuelle."}
              </p>
              <button
                type="button"
                role="menuitem"
                className={menuItemClass}
                onClick={() => {
                  close();
                  onSaveNow();
                }}
                disabled={isSaveNowDisabled}
                aria-keyshortcuts="Control+S Meta+S"
                data-testid="estimate-page-toolbar-save-now-button"
              >
                <span className="flex-1">Sauvegarder maintenant</span>
                <kbd className="text-xs font-normal text-muted-foreground">
                  Ctrl+S
                </kbd>
              </button>
              <p
                className="px-4 pb-2 text-xs text-muted-foreground"
                data-testid="estimate-page-toolbar-last-saved-at"
              >
                {formattedLastSavedAt
                  ? `Dernière sauvegarde : ${formattedLastSavedAt}`
                  : hasPendingChanges
                    ? "Aucune sauvegarde confirmée pour le moment."
                    : "Aucune modification en attente."}
              </p>
              <div
                className="my-1 border-t border-border"
                role="separator"
              />
            </div>
          ) : null}
          <div className="estimate-toolbar-mobile-only" role="none">
            {canSend ? (
              <button
                type="button"
                role="menuitem"
                className={menuItemClass}
                onClick={() => {
                  close();
                  onSend();
                }}
                disabled={isStatusActionsDisabled}
              >
                Finaliser
              </button>
            ) : null}
            {canAccept ? (
              <button
                type="button"
                role="menuitem"
                className={menuItemClass}
                onClick={() => {
                  close();
                  onAccept();
                }}
                disabled={isStatusActionsDisabled}
              >
                Accepter le chiffrage
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                close();
                onExportExcel();
              }}
              disabled={isExcelExportDisabled}
            >
              Exporter Excel
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                close();
                onExportCSV();
              }}
              disabled={isCsvExportDisabled}
            >
              Exporter CSV
            </button>
            <div className="my-1 border-t border-border" role="separator" />
          </div>
          {showImportDpgfSource ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                close();
                onImportDpgfSource();
              }}
              disabled={isImportDpgfSourceDisabled}
              data-testid="estimate-page-toolbar-import-dpgf-source-button"
            >
              {isImportingDpgfSource
                ? "Import du DPGF source…"
                : "Importer le DPGF source"}
            </button>
          ) : null}
          {isEstimateAiDraftEnabled() && onOpenVersionZeroDialog ? (
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                close();
                onOpenVersionZeroDialog();
              }}
              disabled={isVersionZeroActionDisabled}
              data-testid="estimate-page-toolbar-version-zero-button"
            >
              {versionZeroActionLabel}
            </button>
          ) : null}
          {onStudy && <Button type="button" role="menuitem" variant="ghost" className={menuItemClass + " justify-start"}
            disabled={reviewDisabled} title={reviewDisabled ? "Enregistrez le brouillon pour le contrôler." : undefined}
            onClick={() => { close(); onStudy(); }}>Revue de fin d’étude</Button>}
          {onReview && <Button type="button" role="menuitem" variant="ghost" className={menuItemClass + " justify-start"}
            disabled={reviewDisabled} title={reviewDisabled ? "Enregistrez le brouillon pour le contrôler." : undefined}
            onClick={() => { close(); onReview(); }}>Revue du chiffrage</Button>}
          <button
            type="button"
            role="menuitem"
            className={menuItemClass}
            onClick={() => {
              close();
              onOpenExclusions();
            }}
            data-testid="estimate-page-toolbar-exclusions-button"
          >
            Exclusions
          </button>
          <div className="my-1 border-t border-border" role="separator" />
          <button
            type="button"
            role="menuitem"
            className={menuItemClass}
            onClick={() => {
              close();
              onExportDpgf();
            }}
            disabled={isDpgfExportDisabled}
            data-testid="estimate-page-toolbar-export-dpgf-button"
          >
            {isExporting && activeExportMode === "dpgf"
              ? "Export DPGF…"
              : "Exporter DPGF"}
          </button>
          <Button
            variant="ghost"
            role="menuitem"
            className={`${menuItemClass} h-auto justify-start`}
            onClick={() => {
              close();
              onExportDpgfClient();
            }}
            disabled={isDpgfClientExportDisabled}
            data-testid="estimate-page-toolbar-export-dpgf-client-button"
          >
            <span className="flex flex-col items-start">
              <span>
                {isExporting && activeExportMode === "dpgf_client"
                  ? "Export DPGF client…"
                  : "DPGF client (Excel)"}
              </span>
              {dpgfClientExportHint ? (
                <span className="text-xs font-normal text-muted-foreground">{dpgfClientExportHint}</span>
              ) : null}
            </span>
          </Button>
          <button
            type="button"
            role="menuitem"
            className={menuItemClass}
            onClick={() => {
              close();
              onExportBdc();
            }}
            disabled={isBdcExportDisabled}
            data-testid="estimate-page-toolbar-export-bdc-button"
          >
            {isExporting && activeExportMode === "bdc"
              ? "Export BDC V1.1…"
              : "Exporter BDC V1.1"}
          </button>
          {isConsultationOnly && versionStatus === "draft" ? null : <div role="none" className="my-1">
            <EstimatePdfDownloadButton versionId={versionId} versionStatus={versionStatus}
              onBeforeGenerate={onBeforeGeneratePdf} onPrepared={onPdfPrepared} onSuccess={() => onPdfReady?.()} />
          </div>}
          {isConsultationOnly ? null : <div role="none" className="my-1">
            <SaveAsTemplateButton versionId={versionId} />
          </div>}
          {canSend && onAdvancedSend && (
            <Button type="button" variant="ghost" role="menuitem" className={menuItemClass}
              disabled={isStatusActionsDisabled} onClick={() => { close(); onAdvancedSend(); }}>
              Options avancées d’envoi…
            </Button>
          )}
          {canArchive ? (
            <>
              <div className="my-1 border-t border-border" role="separator" />
              <button
                type="button"
                role="menuitem"
                className={`${menuItemClass} text-danger hover:bg-danger-subtle`}
                onClick={() => {
                  close();
                  onArchive();
                }}
                disabled={isArchiveDisabled}
                data-testid="estimate-page-toolbar-archive-button"
              >
                Archiver
              </button>
            </>
          ) : null}
          <div className="my-1 border-t border-border" role="separator" />
          <Link
            role="menuitem"
            className={menuItemClass}
            href="/dashboard/estimates"
            onClick={close}
            data-testid="estimate-page-toolbar-back-to-list-link"
          >
            Retour à la liste
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function EstimateEditorToolbar({
  onBeforeGeneratePdf,
  onPdfPrepared,
  onPdfReady,
  projectId = null,
  projectName,
  versionNumber,
  preliminary = false,
  sendBlockers,
  status,
  autoSaveStatus,
  autoSaveStatusLabel,
  autoSaveStatusClassName,
  showAutoSaveStatus,
  isAutoSaveEnabled,
  hasPendingChanges,
  lastSavedAt,
  isSaveNowDisabled,
  onAutoSaveEnabledChange,
  onSaveNow,
  canSend: canSendEstimate,
  canAccept,
  canArchive,
  isStatusActionsDisabled,
  onSend,
  onAdvancedSend,
  onAccept,
  onOpenExclusions,
  onStudy, onReview, reviewDisabled,
  onArchive,
  onExportExcel,
  onExportCSV,
  onExportDpgf,
  onExportDpgfClient,
  onExportBdc,
  onImportDpgfSource,
  showImportDpgfSource,
  onOpenVersionZeroDialog,
  versionZeroActionLabel = "Préparer un brouillon IA",
  isVersionZeroActionDisabled = false,
  isExcelExportDisabled,
  isCsvExportDisabled,
  isDpgfExportDisabled,
  isDpgfClientExportDisabled,
  dpgfClientExportHint,
  isBdcExportDisabled,
  isExporting,
  exportLoadingLabel,
  activeExportMode,
  isImportingDpgfSource,
  isImportDpgfSourceDisabled,
  versionId,
}: EstimateEditorToolbarProps & ReviewAction & { sendBlockers?: React.ReactNode }) {
  const profile = useOptionalUserContext()?.profile;
  const canSend = canSendEstimate && (!profile || allows(profile, "send"));
  const formattedLastSavedAt = formatLastSavedAt(lastSavedAt);
  const pendingHint = autoSaveStatus === "pending" && !isSaveNowDisabled
    ? `${isAutoSaveEnabled ? autoSaveDelay : "Sauvegarde automatique désactivée"}. Ctrl+S pour enregistrer maintenant`
    : null;
  const autoSaveStatusDescription = [
    `État de synchronisation : ${autoSaveStatusLabel}`,
    pendingHint,
    formattedLastSavedAt && `Dernière sauvegarde : ${formattedLastSavedAt}`,
  ].filter(Boolean).join(". ");
  // Un enregistrement à jour se lit sans attirer l'œil ; un envoi en cours, une erreur ou un conflit gardent leur badge.
  const isQuietAutoSaveStatus = autoSaveStatus === "saved" || autoSaveStatus === "idle";
  const breadcrumbs = projectId
    ? [
        { label: "Affaires", href: "/dashboard/affaires" },
        {
          label: projectName || "Affaire",
          href: `/dashboard/affaires/${projectId}?view=estimate`,
        },
        { label: `V${versionNumber} · Chiffrage` },
      ]
    : [
        { label: "Chiffrages", href: "/dashboard/estimates" },
        { label: `V${versionNumber} · Chiffrage` },
      ];

  return (
    <ProductionRibbonHeader
      breadcrumbs={breadcrumbs}
      title={preliminary ? (
        <>Éditer le <span className="text-danger">préchiffrage</span></>
      ) : "Éditer le chiffrage"}
      titleMeta={
        <>
          <span
            className={estimateStatusClass(status)}
            data-testid="estimate-page-toolbar-status-badge"
          >
            {estimateStatusLabel(status)}
          </span>
          {showAutoSaveStatus ? (
            <span
              className={isQuietAutoSaveStatus ? "estimate-autosave-status" : autoSaveStatusClassName}
              data-testid="estimate-page-toolbar-autosave-status"
              aria-live="polite"
              role="status"
              aria-label={autoSaveStatusDescription}
              title={autoSaveStatusDescription}
            >
              {autoSaveStatus === "saving" ? (
                <span className="inline-flex items-center gap-2">
                  <span
                    className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent"
                    aria-hidden="true"
                  />
                  {autoSaveStatusLabel}
                </span>
              ) : autoSaveStatus === "saved" || autoSaveStatus === "idle" ? (
                <span className="inline-flex items-center gap-2">
                  <CheckIcon aria-hidden="true" size={14} />
                  {autoSaveStatusLabel}
                </span>
              ) : (
                autoSaveStatusLabel
              )}
            </span>
          ) : null}
        </>
      }
      testId="estimate-page-toolbar"
      titleTestId="estimate-page-toolbar-title"
      actions={
        <div
          className="flex items-center gap-2"
          data-testid="estimate-page-toolbar-actions"
        >
          <MoreActionsDropdown
            isConsultationOnly={estimateEditorRights(profile).isConsultationOnly}
            showAutoSaveControls={showAutoSaveStatus}
            isAutoSaveEnabled={isAutoSaveEnabled}
            hasPendingChanges={hasPendingChanges}
            lastSavedAt={lastSavedAt}
            isSaveNowDisabled={isSaveNowDisabled}
            onAutoSaveEnabledChange={onAutoSaveEnabledChange}
            onSaveNow={onSaveNow}
            canSend={canSend}
            canAccept={canAccept}
            isStatusActionsDisabled={isStatusActionsDisabled}
            onSend={onSend}
            onAdvancedSend={onAdvancedSend}
            onAccept={onAccept}
            onExportExcel={onExportExcel}
            onExportCSV={onExportCSV}
            onOpenExclusions={onOpenExclusions}
            onStudy={onStudy} onReview={onReview} reviewDisabled={reviewDisabled}
            onExportDpgf={onExportDpgf}
            onExportDpgfClient={onExportDpgfClient}
            onExportBdc={onExportBdc}
            onImportDpgfSource={onImportDpgfSource}
            showImportDpgfSource={showImportDpgfSource}
            onOpenVersionZeroDialog={onOpenVersionZeroDialog}
            versionZeroActionLabel={versionZeroActionLabel}
            isVersionZeroActionDisabled={isVersionZeroActionDisabled}
            isImportingDpgfSource={isImportingDpgfSource}
            isImportDpgfSourceDisabled={isImportDpgfSourceDisabled}
            isExporting={isExporting}
            isExcelExportDisabled={isExcelExportDisabled}
            isCsvExportDisabled={isCsvExportDisabled}
            isDpgfExportDisabled={isDpgfExportDisabled}
            isDpgfClientExportDisabled={isDpgfClientExportDisabled}
            dpgfClientExportHint={dpgfClientExportHint}
            isBdcExportDisabled={isBdcExportDisabled}
            activeExportMode={activeExportMode}
            versionId={versionId}
            versionStatus={status}
            onBeforeGeneratePdf={onBeforeGeneratePdf}
            onPdfPrepared={onPdfPrepared}
            onPdfReady={onPdfReady}
            canArchive={canArchive}
            onArchive={onArchive}
            isArchiveDisabled={isStatusActionsDisabled}
          />
          <ExportDropdown
            onExportExcel={onExportExcel}
            onExportCSV={onExportCSV}
            excelDisabled={isExcelExportDisabled}
            csvDisabled={isCsvExportDisabled}
            loading={isExporting}
            loadingLabel={exportLoadingLabel}
          />
          {canSend ? sendBlockers : null}
          {canSend ? (
            <Button
              type="button"
              variant={canAccept ? "outline" : "primary"}
              size="md"
              onClick={onSend}
              disabled={isStatusActionsDisabled}
              data-testid="estimate-page-toolbar-send-button"
            >
              Finaliser
            </Button>
          ) : null}
          {canAccept ? (
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={onAccept}
              disabled={isStatusActionsDisabled}
              data-testid="estimate-page-toolbar-accept-button"
            >
              Accepter
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
