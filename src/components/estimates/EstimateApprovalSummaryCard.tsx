import type { ReactNode } from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { RegisterCard } from "@/components/ui/register-card";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import { formatPercent } from "@/lib/format/fr";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const APPROVAL_MONEY_FORMATTER = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const APPROVAL_STATUS_STYLES: Record<
  EstimateApprovalSummary["approvalStatus"],
  { label: string; variant: BadgeVariant }
> = {
  not_required: {
    label: "Non requise",
    variant: "neutral",
  },
  required: {
    label: "À valider",
    variant: "warning",
  },
  in_review: {
    label: "En revue",
    variant: "info",
  },
  approved: {
    label: "Approuvée",
    variant: "success",
  },
  changes_requested: {
    label: "À corriger",
    variant: "danger",
  },
};

const DECISION_LABELS: Record<"missing" | "pending" | "approved" | "rejected", string> =
  {
    missing: "Aucune demande",
    pending: "En attente",
    approved: "Approuvée",
    rejected: "À corriger",
  };

const DECISION_VARIANTS: Record<keyof typeof DECISION_LABELS, BadgeVariant> = {
  missing: "outline",
  pending: "info",
  approved: "success",
  rejected: "danger",
};

const UNAVAILABLE_SIGNAL_LABELS: Record<string, string> = {
  critical_exceptions_count: "Nombre d'exceptions critiques",
  missing_line_evidence_count: "Nombre de lignes sans justificatif",
  dpgf_coverage_bp: "Taux de couverture DPGF",
  takeoff_evidence_coverage_bp: "Taux de couverture des preuves métré",
  total_ht_cents: "Montant total HT",
  margin_bp: "Taux de marge",
  discount_bp: "Taux de remise",
};

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  return DATE_TIME_FORMATTER.format(date);
}

function formatThresholdValue(reason: EstimateApprovalSummary["reasons"][number]) {
  if (reason.signalKey === "total_ht_cents") {
    return APPROVAL_MONEY_FORMATTER.format(reason.thresholdValue / 100);
  }

  if (reason.signalKey === "discount_bp") {
    return formatPercent(reason.thresholdValue / 100, 8);
  }

  if (
    reason.signalKey === "margin_bp" ||
    reason.signalKey === "dpgf_coverage_bp" ||
    reason.signalKey === "takeoff_evidence_coverage_bp"
  ) {
    return formatPercent(reason.thresholdValue / 100);
  }

  return String(reason.thresholdValue);
}

function formatActualValue(reason: EstimateApprovalSummary["reasons"][number]) {
  if (reason.actualValue === null) {
    return "Indisponible";
  }

  if (reason.signalKey === "total_ht_cents") {
    return APPROVAL_MONEY_FORMATTER.format(reason.actualValue / 100);
  }

  if (reason.signalKey === "discount_bp") {
    return formatPercent(reason.actualValue / 100, 8);
  }

  if (
    reason.signalKey === "margin_bp" ||
    reason.signalKey === "dpgf_coverage_bp" ||
    reason.signalKey === "takeoff_evidence_coverage_bp"
  ) {
    return formatPercent(reason.actualValue / 100);
  }

  return String(reason.actualValue);
}

export function EstimateApprovalSummaryCard({
  summary,
  title = "Approbation",
  children,
}: Readonly<{
  summary: EstimateApprovalSummary;
  title?: string;
  children?: ReactNode;
}>) {
  const status = APPROVAL_STATUS_STYLES[summary.approvalStatus];
  const [reason] = summary.reasons;
  const threshold = summary.approvalStatus === "required" && summary.reasons.length === 1 &&
    reason.signalKey === "total_ht_cents" && reason.sourceState === "ready" && reason.approvalStatus === "missing" &&
    reason.actualValue !== null && reason.actualValue > reason.thresholdValue ? reason : null;

  return (
    <RegisterCard title={title} actions={<Badge variant={status.variant}>{status.label}</Badge>}>
      <p className="-mt-2 text-xs text-muted-foreground">Analyse du {formatDateTime(summary.evaluatedAt)}</p>

      {summary.approvalStatus === "required" && !summary.permissions.canPrepareRequest && !summary.activeCycle && (
        <p className="mt-2 text-sm text-foreground-secondary">
          Votre profil ne permet pas de préparer cette demande. Contactez le responsable du chiffrage.
        </p>
      )}

      {threshold ? (
        <p className="mt-2 text-sm text-foreground">
          Le montant de <strong>{formatActualValue(threshold)} HT</strong> dépasse le seuil de validation
          de <strong>{formatThresholdValue(threshold)}</strong>.
        </p>
      ) : summary.reasons.length === 0 ? summary.approvalStatus === "not_required" ? null : (
        <p className="mt-2 text-sm text-foreground-secondary">Aucun seuil déclenché.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {summary.reasons.map((reason) => {
            const decisionKey =
              reason.approvalStatus === "pending" ||
              reason.approvalStatus === "approved" ||
              reason.approvalStatus === "rejected"
                ? reason.approvalStatus
                : "missing";

            return (
              <li
                key={`${reason.ruleId}-${reason.approvalId ?? "none"}`}
                className="py-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-foreground">
                      {reason.label}
                    </p>
                    <p className="mt-1 break-words text-sm text-foreground-secondary">
                      {/* The tag says it is approved. */}
                      {decisionKey === "approved" ? reason.message.replace(/ Approbation enregistrée\.$/, "") : reason.message}
                    </p>
                  </div>
                  {/* The card's own tag already says it when they agree. */}
                  {DECISION_LABELS[decisionKey] === status.label ? null : (
                    <Badge variant={DECISION_VARIANTS[decisionKey]} size="sm">
                      {DECISION_LABELS[decisionKey]}
                    </Badge>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {summary.unavailableSignals.length > 0 ? (
        <div className="mt-4 text-xs text-foreground-secondary">
          <p className="font-medium text-foreground">Pas encore évalués</p>
          <p className="mt-1">
            {summary.unavailableSignals
              .map((signal) => UNAVAILABLE_SIGNAL_LABELS[signal] ?? signal)
              .join(", ")}
          </p>
        </div>
      ) : null}

      {/* The actions may render nothing: no line is drawn over an empty foot. */}
      {children ? <div className="mt-4 border-t border-border pt-4 empty:hidden">{children}</div> : null}
    </RegisterCard>
  );
}
