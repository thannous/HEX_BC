"use client";

import dynamic from "next/dynamic";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { EstimateEditorAlertsProps } from "@/hooks/estimate-editor-view-props";
import { plural } from "@/lib/text/plural";

const EstimateMutationRecoveryAlert = dynamic(() =>
  import("./EstimateMutationRecoveryAlert").then((module) => module.EstimateMutationRecoveryAlert)
);

const ALERT_WITH_ACTION_CLASS = "flex flex-wrap items-center justify-between gap-4";

export function EstimateEditorAlerts({
  statusError,
  isViewerReadOnly,
  isDraftLockedByOther,
  lockHolderLabel,
  isAdmin,
  isForcingDraftUnlock,
  onForceUnlockDraftLock,
  onRecoverDraftLock,
  isRecoveringDraftLock,
  draftLockError,
  conflictMessage,
  isReloadingVersion,
  onReloadAfterConflict,
  hasRestorableDraft,
  onRestoreConflictDraft,
  totalsOutOfSync,
  isTotalCapped = false,
  isSaveBlocked,
  onRetryTotalsSave,
  isStatusReadOnly,
  bulkSuggestAppliedCount,
  onUndoBulkSuggest,
  isUndoingBulkSuggest,
  isUndoBulkSuggestDisabled,
  importSummaryMessage,
  actionNotice,
  actionError,
  batchRecovery,
}: EstimateEditorAlertsProps) {
  const retry = onRecoverDraftLock && !isViewerReadOnly && !isStatusReadOnly ? (
    <Button type="button" variant="outline" size="md" onClick={onRecoverDraftLock}
      disabled={isRecoveringDraftLock || isReloadingVersion || isForcingDraftUnlock}>
      {isDraftLockedByOther ? "Vérifier la disponibilité" : "Reprendre l'édition"}
    </Button>
  ) : null;
  return (
    <div data-testid="estimate-editor-alerts">
      {batchRecovery?.message ? <EstimateMutationRecoveryAlert recovery={batchRecovery} /> : null}
      {statusError && (
        <Alert variant="danger" className="mb-4" data-testid="estimate-editor-alert-status-error">
          {statusError}
        </Alert>
      )}

      {isViewerReadOnly ? (
        <Alert variant="info" className="mb-4" data-testid="estimate-editor-alert-viewer-read-only">
          Lecture seule : votre profil ne permet pas de modifier ce chiffrage.
        </Alert>
      ) : null}

      {isDraftLockedByOther && (
        <Alert
          variant="warning"
          className="mb-4"
          data-testid="estimate-editor-alert-draft-locked"
        >
          <div className={ALERT_WITH_ACTION_CLASS}>
            <span>Verrouillé par {lockHolderLabel}.</span>
            {retry}
            {isAdmin ? (
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={onForceUnlockDraftLock}
                // Les vérifications périodiques ne doivent pas masquer la commande de l’administrateur.
                disabled={isForcingDraftUnlock}
                data-testid="estimate-editor-alert-force-unlock-button"
              >
                {isForcingDraftUnlock ? "Déverrouillage…" : "Forcer le déverrouillage"}
              </Button>
            ) : null}
          </div>
        </Alert>
      )}

      {draftLockError && !isDraftLockedByOther ? (
        <Alert variant="warning" className="mb-4" data-testid="estimate-editor-alert-draft-lock-error">
          <div className={ALERT_WITH_ACTION_CLASS}>
            <span>{draftLockError}</span>
            {retry}
          </div>
        </Alert>
      ) : null}

      {conflictMessage ? (
        <Alert
          variant="warning"
          className="mb-4"
          data-testid="estimate-editor-alert-conflict"
        >
          <div className={ALERT_WITH_ACTION_CLASS}>
            <span>
              {conflictMessage}. Rechargez la version.
            </span>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={onReloadAfterConflict}
              disabled={isReloadingVersion}
              data-testid="estimate-editor-alert-reload-button"
            >
              {isReloadingVersion ? "Rechargement…" : "Recharger"}
            </Button>
          </div>
        </Alert>
      ) : null}

      {hasRestorableDraft && !conflictMessage ? (
        <Alert
          variant="info"
          className="mb-4"
          data-testid="estimate-editor-alert-restorable-draft"
        >
          <div className={ALERT_WITH_ACTION_CLASS}>
            <span>Des modifications non enregistrées ont été conservées.</span>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={onRestoreConflictDraft}
              data-testid="estimate-editor-alert-restore-draft-button"
            >
              Restaurer mes changements
            </Button>
          </div>
        </Alert>
      ) : null}

      {isTotalCapped ? (
        <Alert
          variant="danger"
          className="mb-4"
          data-testid="estimate-editor-alert-total-capped"
        >
          Total au-delà de la limite de 21 474 836,47 € : le montant affiché est{" "}
          <strong>plafonné, donc inférieur au montant réel</strong>. Scindez le devis avant de l&apos;envoyer.
        </Alert>
      ) : null}
      {totalsOutOfSync && !isSaveBlocked ? (
        <Alert variant="warning" className="mb-4" data-testid="estimate-editor-alert-totals-out-of-sync">
          <div className={ALERT_WITH_ACTION_CLASS}>
            <span>
              Totaux non enregistrés. Vos modifications sont conservées.
            </span>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={onRetryTotalsSave}
              data-testid="estimate-editor-alert-retry-save-button"
            >
              Réessayer
            </Button>
          </div>
        </Alert>
      ) : null}

      {isStatusReadOnly ? (
        <Alert variant="info" className="mb-4" data-testid="estimate-editor-alert-status-read-only">
          Lecture seule : ce devis n&apos;est plus un brouillon.
        </Alert>
      ) : null}

      {bulkSuggestAppliedCount ? (
        <Alert
          variant="info"
          className="mb-4"
          data-testid="estimate-editor-alert-bulk-suggest-applied"
        >
          <div className={ALERT_WITH_ACTION_CLASS}>
            <span>Suggestions appliquées sur {plural(bulkSuggestAppliedCount, "ligne")}.</span>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={onUndoBulkSuggest}
              disabled={isUndoingBulkSuggest || isUndoBulkSuggestDisabled}
              data-testid="estimate-editor-alert-undo-bulk-suggest-button"
            >
              {isUndoingBulkSuggest ? "Annulation…" : "Annuler les suggestions"}
            </Button>
          </div>
        </Alert>
      ) : null}

      {importSummaryMessage ? (
        <Alert variant="info" className="mt-4" data-testid="estimate-editor-alert-import-summary">
          {importSummaryMessage}
        </Alert>
      ) : null}

      {actionNotice ? (
        <Alert
          variant="info"
          className="mt-4"
          aria-live="polite"
          data-testid="estimate-editor-alert-action-notice"
        >
          {actionNotice}
        </Alert>
      ) : null}
      {actionError ? (
        <Alert
          variant="danger"
          className="mt-4"
          aria-live="assertive"
          data-testid="estimate-editor-alert-action-error"
        >
          {actionError}
        </Alert>
      ) : null}
    </div>
  );
}
