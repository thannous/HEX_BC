"use client";

import { clientText } from "@/lib/text/client-text";
import { useCallback, useRef, useState, useTransition } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";

import { EstimateSendBlockerList, sendBlockersTitle } from "@/components/estimates/EstimateSendBlockers";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { DRAFT_LOCK_HEARTBEAT_INTERVAL_MS } from "@/hooks/useDraftLock";
import {
  acquireEstimateDraftLock,
  releaseEstimateDraftLock,
  renewEstimateDraftLock,
} from "@/lib/estimates/client-locks";
import { useEstimateDeliveryBlockers, type InitialDeliveryBlockers } from "@/components/estimates/useEstimateDeliveryBlockers";
import { getEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { hasEstimateEditorMutationSession } from "@/lib/estimates/editor-mutations";
import { ESTIMATE_DRAFT_LOCK_SESSION_HEADER } from "@/lib/estimates/lock-session";
import type { EstimateStatus } from "@/lib/estimates/status";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { SendIcon } from "lucide-react";

const SendEstimateModal = dynamic(
  () => import("@/components/estimates/SendEstimateModal").then((module) => module.SendEstimateModal),
  { loading: () => <p role="status">Chargement de l&apos;envoi…</p> }
);

type EstimateEmailDispatchProblem = {
  id: string;
  status: "unknown" | "failed";
  lastErrorMessage: string | null;
};

type EstimateStatusActionsProps = {
  preliminary?: boolean;
  initialBlockers?: InitialDeliveryBlockers;
  /** The approval card stands under this one and says which rule waits. */
  approvalBelow?: boolean;
  /** No other rule holds the send. */
  approvalAlone?: boolean;
  versionId: string;
  currentStatus: EstimateStatus;
  /** updated_at réel de la version, utilisé comme jeton de concurrence (If-Match). */
  updatedAt: string;
  projectName?: string;
  /** The affaire, for the register's blockers. */
  projectId?: string | null;
  clientEmail?: string;
  emailDispatchProblem?: EstimateEmailDispatchProblem | null;
};

const STATUS_TRANSITIONS: Record<
  EstimateStatus,
  { label: string; nextStatus: EstimateStatus }[]
> = {
  draft: [{ label: "Marquer envoyé", nextStatus: "sent" }],
  sending: [],
  sent: [
    { label: "Marquer accepté", nextStatus: "accepted" },
    { label: "Archiver", nextStatus: "archived" },
  ],
  accepted: [{ label: "Archiver", nextStatus: "archived" }],
  archived: [],
};

const SEND_ICON = <SendIcon aria-hidden="true" />;

export function EstimateStatusActions({
  preliminary = false,
  initialBlockers,
  approvalBelow = false,
  approvalAlone = false,
  versionId,
  currentStatus,
  updatedAt,
  projectName,
  projectId = null,
  clientEmail,
  emailDispatchProblem = null,
}: EstimateStatusActionsProps) {
  const router = useRouter();
  const [isPending, setIsPending] = useState(false);
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [sendModalMounted, setSendModalMounted] = useState(false);
  const [isRefreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { sendBlockers, refused, notice, beforeRefresh, dismissNotice } = useEstimateDeliveryBlockers(
    versionId, updatedAt, currentStatus === "draft", initialBlockers
  );
  const displayedError = error ?? (refused
    ? "Envoi refusé."
    : null);
  const statusChangePendingRef = useRef(false);

  const handlePdfReady = useCallback(() => {
    setError(null);
    beforeRefresh("pdf");
    startRefresh(() => router.refresh());
  }, [beforeRefresh, router]);

  const handleStatusChange = useCallback(
    async (nextStatus: EstimateStatus) => {
      if (statusChangePendingRef.current) return;
      statusChangePendingRef.current = true;
      setIsPending(true);
      setError(null);
      dismissNotice();
      let ownsNewLease = false;
      let intervalId: number | undefined;
      let renewal: Promise<void> | null = null;
      const releaseNewLease = async () => {
        if (!ownsNewLease) return;
        ownsNewLease = false;
        await releaseEstimateDraftLock(versionId, { keepalive: true });
      };
      const releaseOnUnload = () => {
        void releaseNewLease().catch(() => undefined);
      };
      try {
        if (typeof updatedAt !== "string" || updatedAt.trim().length === 0) {
          throw new Error("La page n'est plus à jour. Rechargez-la avant de réessayer.");
        }
        const requiresDraftLock = currentStatus === "draft";
        if (requiresDraftLock) {
          const unavailable = "Ce devis est ouvert dans une autre page. Réessayez quand il sera disponible.";
          try {
            const existing = await renewEstimateDraftLock(versionId);
            if (!existing.renewed || existing.lock?.isOwnedByCurrentSession !== true) {
              throw new Error(unavailable);
            }
          } catch (leaseError) {
            if (!isEstimateApiError(leaseError) || leaseError.status !== 404) throw leaseError;
            const acquired = await acquireEstimateDraftLock(versionId);
            if (!acquired.acquired || acquired.lock?.isOwnedByCurrentSession !== true) {
              throw new Error(unavailable);
            }
            // An editor in this page owns its lease lifecycle, including release.
            ownsNewLease = !hasEstimateEditorMutationSession(versionId);
          }
          window.addEventListener("beforeunload", releaseOnUnload);
          intervalId = window.setInterval(() => {
            if (renewal) return;
            renewal = renewEstimateDraftLock(versionId)
              .then((result) => {
                if (!result.renewed || result.lock?.isOwnedByCurrentSession !== true) {
                  throw new Error(unavailable);
                }
              })
              .catch(() => {
                // An acknowledged status request decides the workflow result.
                // A lost heartbeat never forces takeover or resubmits status.
                if (intervalId !== undefined) window.clearInterval(intervalId);
              })
              .finally(() => { renewal = null; });
          }, DRAFT_LOCK_HEARTBEAT_INTERVAL_MS);
        }
        const response = await fetch(`/api/estimates/${versionId}/status`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            // Jeton de concurrence réel : ne jamais fabriquer un horodatage,
            // sous peine de conflit systématique ou de contournement.
            "If-Match": updatedAt,
            ...(requiresDraftLock
              ? { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: getEstimateDraftLockSessionId(versionId) }
              : {}),
          },
          // Pas de force: la transition draft -> sent passe par le gating
          // (anomalies bloquantes, PDF, scellement). Le forçage reste réservé
          // au flux d'envoi dédié réservé aux administrateurs.
          body: JSON.stringify({ status: nextStatus }),
        });

        if (!response.ok) {
          const data = await response.json().catch(() => null);
          const errorObject =
            data && typeof data === "object" && "error" in data
              ? (data as { error?: { message?: string; code?: string } }).error
              : null;
          const code = errorObject?.code;
          let message =
            errorObject?.message ?? "Impossible de mettre à jour le statut.";
          if (code === "ESTIMATE_GATING_BLOCKED") {
            // Freezing an unsealed V3 draft can advance the revision before a refusal.
            // Refresh the page and its links together, without checking the old token.
            beforeRefresh("refused");
            startRefresh(() => router.refresh());
            return;
          } else if (code === "VERSION_CONFLICT") {
            message =
              "Le devis a été modifié entre-temps. Rechargez la page avant de réessayer.";
          }
          setError(message);
          return;
        }

        beforeRefresh("status");
        startRefresh(() => router.refresh());
      } catch (statusError) {
        setError(userErrorMessage(statusError, "Impossible de mettre à jour le statut. Réessayez."));
      } finally {
        if (intervalId !== undefined) window.clearInterval(intervalId);
        window.removeEventListener("beforeunload", releaseOnUnload);
        if (renewal) await renewal;
        await releaseNewLease().catch(() => undefined);
        statusChangePendingRef.current = false;
        setIsPending(false);
      }
    },
    [versionId, currentStatus, updatedAt, router, beforeRefresh, dismissNotice]
  );

  const [providerMessageId, setProviderMessageId] = useState("");
  const canMarkEmailSent = emailDispatchProblem?.status === "unknown";

  const handleMarkEmailSent = useCallback(async () => {
    if (!emailDispatchProblem || emailDispatchProblem.status !== "unknown") {
      return;
    }
    const providerId = providerMessageId.trim();
    if (!providerId) {
      setError(
        "Saisissez l'identifiant du message pour marquer l'envoi."
      );
      return;
    }
    setIsPending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/estimates/${versionId}/email-dispatch/reconcile`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dispatchId: emailDispatchProblem.id,
            resolution: "sent",
            providerId,
          }),
        }
      );
      if (!response.ok) {
        setError("L'e-mail n'a pas pu être marqué comme envoyé. Réessayez.");
        return;
      }
      router.refresh();
    } catch {
      setError("L'e-mail n'a pas pu être marqué comme envoyé. Réessayez.");
    } finally {
      setIsPending(false);
    }
  }, [emailDispatchProblem, providerMessageId, router, versionId]);

  const transitions = STATUS_TRANSITIONS[currentStatus].filter(
    ({ nextStatus }) => !preliminary || nextStatus !== "accepted"
  );
  const showEmailButton =
    currentStatus === "draft" ||
    currentStatus === "sending" ||
    currentStatus === "sent";

  if (transitions.length === 0 && !showEmailButton && !emailDispatchProblem) {
    return null;
  }

  const label = preliminary ? "Préchiffrage" : "Devis";
  const defaultSubject = projectName ? `${label} - ${clientText(projectName)}` : label;

  return (
    <>
      {emailDispatchProblem ? (
        <Alert
          variant="warning"
          className="mb-4"
          data-testid="estimate-email-dispatch-problem"
        >
          <AlertDescription>
            <p>
              {emailDispatchProblem.status === "unknown"
                ? "Envoi par e-mail indéterminé : le message est peut-être parti."
                : "Envoi par e-mail échoué."}
            </p>
            {emailDispatchProblem.lastErrorMessage ? (
              <Disclosure label="Détail technique">
                <p className="text-xs break-words">{emailDispatchProblem.lastErrorMessage}</p>
              </Disclosure>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={isPending || isRefreshing}
                onClick={() => {
                  setSendModalMounted(true);
                  setSendModalOpen(true);
                }}
              >
                Renvoyer
              </Button>
              {canMarkEmailSent ? (
                <>
                  <Input
                    type="text"
                    size="sm"
                    className="w-full max-w-56"
                    placeholder="Identifiant du message"
                    aria-label="Identifiant du message chez le fournisseur d'e-mail"
                    value={providerMessageId}
                    disabled={isPending}
                    onChange={(event) => setProviderMessageId(event.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPending || providerMessageId.trim().length === 0}
                    onClick={() => void handleMarkEmailSent()}
                  >
                    Marquer envoyé
                  </Button>
                </>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {showEmailButton && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending || isRefreshing}
            onClick={() => {
              setSendModalMounted(true);
              setSendModalOpen(true);
            }}
            leftIcon={SEND_ICON}
          >
            {currentStatus === "draft"
              ? "Envoyer par e-mail"
              : currentStatus === "sending"
                ? "Reprendre l'envoi"
                : "Renvoyer par e-mail"}
          </Button>
        )}
        {transitions.map((transition) => (
          <Button
            key={transition.nextStatus}
            disabled={isRefreshing}
            type="button"
            variant="outline"
            size="sm"
            loading={isPending}
            onClick={() => void handleStatusChange(transition.nextStatus)}
          >
            {transition.label}
          </Button>
        ))}
      </div>
      {displayedError && (
        <p className="mt-2 text-sm text-danger" role="alert">
          {displayedError}
        </p>
      )}
      {sendBlockers && currentStatus === "draft" ? (
        <Alert variant="warning" className="mt-4" data-testid="estimate-send-blockers-alert">
          <AlertTitle>{sendBlockersTitle(sendBlockers.length)}</AlertTitle>
          <AlertDescription>
            <EstimateSendBlockerList
              dense
              flags={sendBlockers}
              approvalBelow={approvalBelow}
              approvalAlone={approvalAlone}
              versionId={versionId}
              versionStatus={currentStatus}
              projectId={projectId}
              onPdfReady={handlePdfReady}
            />
          </AlertDescription>
        </Alert>
      ) : null}
      {notice ? (
        <p className="mt-2 text-sm text-success" role="status">
          {notice}
        </p>
      ) : null}
      {sendModalMounted && <SendEstimateModal
        open={sendModalOpen}
        onClose={() => setSendModalOpen(false)}
        versionId={versionId}
        versionStatus={currentStatus}
        versionUpdatedAt={updatedAt}
        preliminary={preliminary}
        defaultSubject={defaultSubject}
        defaultRecipient={clientEmail}
        onSent={() => router.refresh()}
        onPdfPrepared={() => startRefresh(() => router.refresh())}
      />}
    </>
  );
}
