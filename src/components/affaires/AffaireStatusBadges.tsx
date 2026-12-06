"use client";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import type { AffaireListItem, AffaireStatus } from "./types";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const STATUS_BADGE: Record<AffaireStatus, { label: string; variant: BadgeVariant }> = {
  draft: { label: "Brouillon", variant: "neutral" },
  sending: { label: "Envoi en cours", variant: "info" },
  sent: { label: "Envoyé", variant: "info" },
  accepted: { label: "Accepté", variant: "success" },
  archived: { label: "Archivé", variant: "neutral" },
};

const APPROVAL_BADGE: Record<string, { label: string; variant: BadgeVariant }> = {
  required: { label: "À valider", variant: "warning" },
  in_review: { label: "En revue", variant: "info" },
  approved: { label: "Approuvée", variant: "success" },
  changes_requested: { label: "À reprendre", variant: "danger" },
};

type StateItem = Pick<AffaireListItem, "currentStatus" | "currentApprovalStatus"> & { hasCurrentVersion: boolean };

/**
 * Where the affaire stands, read from its current version: its status, then its internal approval when one is
 * tracked; « Aucun chiffrage » before any version.
 */
export function AffaireStateBadges({ item, className }: Readonly<{ item: StateItem; className?: string }>) {
  const status = item.hasCurrentVersion && item.currentStatus ? STATUS_BADGE[item.currentStatus] : null;
  const approval = item.currentApprovalStatus ? APPROVAL_BADGE[item.currentApprovalStatus] : undefined;
  return (
    <span className={className}>
      {status ? (
        <Badge variant={status.variant}>{status.label}</Badge>
      ) : (
        <span className="text-muted-foreground">Aucun chiffrage</span>
      )}
      {approval ? <Badge variant={approval.variant}>{approval.label}</Badge> : null}
    </span>
  );
}

/** « V3 », and the accepted version beside it when it is another one: « V3 · V2 acceptée ». */
export function currentAndAcceptedVersionLabel(
  item: Pick<AffaireListItem, "currentVersionNumber" | "acceptedVersionNumber">,
): string | null {
  if (item.currentVersionNumber === null) return null;
  const accepted = item.acceptedVersionNumber;
  return accepted !== null && accepted !== item.currentVersionNumber
    ? `V${item.currentVersionNumber} · V${accepted} acceptée`
    : `V${item.currentVersionNumber}`;
}
