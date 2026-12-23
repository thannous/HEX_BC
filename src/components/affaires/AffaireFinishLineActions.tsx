"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState, useTransition } from "react";

import type { AffaireHubFinishLineSummaryResult } from "@/lib/affaires/server";
import { exportEstimate } from "@/lib/estimates/export-client";
import type { EstimateStatus } from "@/lib/estimates/status";
import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { SendEstimateModal } from "@/components/estimates/SendEstimateModal";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/feedback/toast-provider";
import {
  describeSubmissionCheck,
  isPdfFinishLineFlag,
  resolveSubmissionReadiness,
} from "./AffairePilotagePanel.logic";
import { Ban, TriangleAlert } from "lucide-react";
import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { estimateStatusLabel } from "@/lib/estimates/status";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

type AffaireFinishLineActionsProps = {
  projectId: string;
  projectName: string;
  currentVersion:
    | {
        id: string;
        status: EstimateStatus;
        versionNumber: number;
        preliminary?: boolean;
        updatedAt?: string;
      }
    | null;
  finishLineSummary?: AffaireHubFinishLineSummaryResult | null;
  /** TI-768: the e-mail of the affaire's interlocutor, proposed as the recipient of the send; still editable. */
  recipientEmail?: string | null;
};

type FeedbackState =
  | {
      tone: "success" | "error";
      message: string;
    }
  | null;

function canSendEstimateByEmail(
  currentVersion: AffaireFinishLineActionsProps["currentVersion"]
) {
  return (
    currentVersion !== null &&
    (currentVersion.status === "draft" ||
      currentVersion.status === "sending" ||
      currentVersion.status === "sent")
  );
}

function getSendActionState(
  currentVersion: AffaireFinishLineActionsProps["currentVersion"],
  finishLineSummary: AffaireFinishLineActionsProps["finishLineSummary"]
) {
  if (currentVersion?.status === "sending") {
    return {
      status: "warning" as const,
      note: "Un envoi est déjà engagé. Reprenez-le avec les mêmes données pour éviter un doublon.",
      disabled: false,
    };
  }

  if (currentVersion && !canSendEstimateByEmail(currentVersion)) {
    return {
      status: "unavailable" as const,
      note: `Devis ${estimateStatusLabel(currentVersion.status).toLowerCase()} : il ne peut plus être envoyé.`,
      disabled: true,
    };
  }

  const submissionReadiness = resolveSubmissionReadiness(finishLineSummary);
  if (!submissionReadiness) {
    return {
      status: "waiting" as const,
      note: "Contrôles non chargés. Rechargez la page.",
      disabled: true,
    };
  }

  if (submissionReadiness.status === "ready") {
    return {
      status: "ready" as const,
      note: "L'e-mail joint le PDF de cette version. Vous confirmerez l'envoi à l'étape suivante.",
      disabled: false,
    };
  }

  if (submissionReadiness.status === "warning") {
    return {
      status: "warning" as const,
      note: `${plural(submissionReadiness.alerts.length, "point")} à vérifier avant l’envoi.`,
      disabled: false,
    };
  }

  if (submissionReadiness.status === "blocked") {
    const hasOnlyPdfBlocker =
      submissionReadiness.blockers.length > 0 &&
      submissionReadiness.blockers.every((flag) => isPdfFinishLineFlag(flag));

    return {
      status: "blocked" as const,
      note: hasOnlyPdfBlocker
        ? "Générez d’abord le PDF."
        : null,
      disabled: true,
    };
  }

  return {
    status: "unavailable" as const,
    note:
      submissionReadiness.errorMessage ??
      "Contrôles avant envoi indisponibles. Rechargez la page.",
    disabled: true,
  };
}

export function AffaireFinishLineActions({
  projectId,
  projectName,
  currentVersion,
  finishLineSummary,
  recipientEmail,
}: Readonly<AffaireFinishLineActionsProps>) {
  const router = useRouter();
  const toast = useToast();
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [isRefreshingPdf, startPdfRefresh] = useTransition();
  const [pdfFeedback, setPdfFeedback] = useState<FeedbackState>(null);
  const [isExportingBdc, setIsExportingBdc] = useState(false);
  const [bdcError, setBdcError] = useState<string | null>(null);
  const submissionReadiness = resolveSubmissionReadiness(finishLineSummary);
  const checks = [...(submissionReadiness?.blockers ?? []), ...(submissionReadiness?.alerts ?? [])];
  const sendActionState = getSendActionState(currentVersion, finishLineSummary);
  const defaultSubject = useMemo(() => {
    if (!currentVersion) {
      return `Devis - ${projectName}`;
    }

    return `${currentVersion.preliminary ? "Préchiffrage" : "Devis"} - ${projectName} V${currentVersion.versionNumber}`;
  }, [currentVersion, projectName]);

  const handleExportBdc = useCallback(async () => {
    if (!currentVersion || isExportingBdc) return;

    setIsExportingBdc(true);
    setBdcError(null);

    try {
      const result = await exportEstimate(currentVersion.id, "xlsx", { mode: "bdc" });
      toast.success({
        title: "BDC exporté",
        description: result.filename,
      });
    } catch (error) {
      const message = userErrorMessage(error, "Impossible d'exporter le BDC.");
      setBdcError(message);
      toast.error({
        title: "Export BDC indisponible",
        description: message,
      });
    } finally {
      setIsExportingBdc(false);
    }
  }, [currentVersion, isExportingBdc, toast]);

  return (
    <section id="finish-line-output" aria-labelledby="finish-line-output-title" className="mt-6 scroll-mt-24 border-t border-border-subtle pt-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id="finish-line-output-title" className="text-lg font-semibold">Documents et envoi</h3>
        {currentVersion ? (
          <span className="flex items-center gap-2 text-sm">
            <span className="typo-data">V{currentVersion.versionNumber}</span>
            <EstimateStatusBadge status={currentVersion.status} />
          </span>
        ) : null}
      </div>

      {!currentVersion ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <p className="text-muted-foreground">Aucun devis à envoyer.</p>
          <Link href={`/dashboard/estimates/new?projectId=${projectId}`} className={buttonVariants({ variant: "outline" })}>
            Créer un devis
          </Link>
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-y-6 max-xl:divide-y max-xl:divide-border-subtle xl:grid-cols-3 xl:divide-x xl:divide-border-subtle max-xl:[&>article:not(:first-child)]:pt-6 xl:[&>article:not(:first-child)]:pl-6 xl:[&>article:not(:last-child)]:pr-6">
            <article className="min-w-0">
              <h4 className="text-sm font-semibold">PDF du devis</h4>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                <div data-testid="affaire-finish-line-pdf">
                  <EstimatePdfDownloadButton
                    versionId={currentVersion.id}
                    versionStatus={currentVersion.status}
                    // Layout-only: a className already selects the outline/md button.
                    className="self-start"
                    label="Préparer le PDF"
                    processingLabel="Génération du PDF…"
                    showInlineError={false}
                    onSuccess={() => {
                      const successMessage = `PDF prêt pour la version V${currentVersion.versionNumber}.`;
                      setPdfFeedback({ tone: "success", message: successMessage });
                      toast.success({
                        title: "PDF prêt",
                        description: successMessage,
                      });
                      router.refresh();
                    }}
                    onError={(message) => {
                      setPdfFeedback({ tone: "error", message });
                    }}
                  />
                </div>
                <Link href={`/dashboard/estimates/${currentVersion.id}/print`} className={buttonVariants({ variant: "link" })}>
                  Voir la version imprimable
                </Link>
              </div>
              {pdfFeedback ? (
                <p role={pdfFeedback.tone === "error" ? "alert" : "status"}
                  className={cn("mt-4 text-sm font-medium", pdfFeedback.tone === "error" ? "text-danger" : "text-success")}>
                  {pdfFeedback.message}
                </p>
              ) : null}
            </article>

            <article className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">E-mail client</h4>
                <Badge
                  variant={
                    sendActionState.status === "ready"
                      ? "success"
                      : sendActionState.status === "warning"
                        ? "warning"
                        : sendActionState.status === "blocked"
                          ? "danger"
                          : "neutral"
                  }
                >
                  {sendActionState.status === "ready"
                    ? "Prêt"
                    : sendActionState.status === "warning"
                      ? "À vérifier"
                      : sendActionState.status === "blocked"
                        ? "Envoi bloqué"
                        : "En attente"}
                </Badge>
              </div>
              {sendActionState.note && <p className="mt-2 text-sm text-muted-foreground">
                {sendActionState.note}
              </p>}
              {checks.length > 0 && <ul className="mt-2 space-y-2 text-sm" aria-label="Contrôles avant envoi">
                {checks.map(flag => {
                  const item = flag.category === "estimate_quality" && currentVersion.status === "draft"
                    && finishLineSummary?.versionId === currentVersion.id && flag.item_ids?.[0];
                  const blocking = flag.severity === "blocking";
                  const label = describeSubmissionCheck(flag);
                  const Icon = blocking ? Ban : TriangleAlert;
                  return <li key={flag.key} className="flex items-start gap-2 wrap-anywhere">
                    <Icon className={cn("mt-1 size-3.5 shrink-0", blocking ? "text-danger" : "text-warning")} aria-hidden="true" />
                    <span className="sr-only">{blocking ? "Blocage" : "À vérifier"}</span>
                    {item ? <Link href={`/dashboard/estimates/${currentVersion.id}/edit?focusItemId=${encodeURIComponent(item)}`}
                      className="font-medium text-primary underline underline-offset-2">
                      {label}<span className="sr-only"> · Ouvrir la première ligne concernée</span>
                    </Link> : label}
                  </li>;
                })}
              </ul>}
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                <div data-testid="affaire-finish-line-email">
                  <Button onClick={() => setSendModalOpen(true)} disabled={sendActionState.disabled || isRefreshingPdf}>
                    {currentVersion.status === "sending" ? "Reprendre l'envoi" : "Préparer l'envoi"}
                  </Button>
                </div>
                {/* Sent another way, or accepted: both are marked on the estimate page (TI-691). */}
                {currentVersion.status === "draft" || (currentVersion.status === "sent" && !currentVersion.preliminary) ? (
                  <Link href={`/dashboard/estimates/${currentVersion.id}`} className={buttonVariants({ variant: "link" })}>
                    {currentVersion.status === "draft"
                      ? "Marquer envoyé sur la page du devis"
                      : "Marquer accepté sur la page du devis"}
                  </Link>
                ) : null}
              </div>
            </article>

            <article className="min-w-0">
              <h4 className="text-sm font-semibold">Export BDC</h4>
              <div className="mt-4" data-testid="affaire-finish-line-bdc">
                <Button variant="outline" onClick={() => void handleExportBdc()} loading={isExportingBdc}>
                  {isExportingBdc ? "Export du BDC…" : "Exporter le BDC"}
                </Button>
              </div>
              {bdcError ? (
                <p className="mt-4 text-sm font-medium text-danger" role="alert">
                  {bdcError}
                </p>
              ) : null}
            </article>
          </div>

          <SendEstimateModal
            open={sendModalOpen}
            onClose={() => setSendModalOpen(false)}
            versionId={currentVersion.id}
            versionStatus={currentVersion.status}
            versionUpdatedAt={currentVersion.updatedAt}
            preliminary={currentVersion.preliminary}
            defaultSubject={defaultSubject}
            defaultRecipient={recipientEmail ?? undefined}
            onPdfPrepared={() => startPdfRefresh(() => router.refresh())}
            onSent={() => {
              setSendModalOpen(false);
              router.refresh();
            }}
          />

        </>
      )}
    </section>
  );
}
