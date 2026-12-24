import type { Database } from "@/types/database";

export type EstimateStatus = Database["public"]["Enums"]["estimate_status"];

export const ESTIMATE_STATUS_VALUES = [
  "draft",
  "sending",
  "sent",
  "accepted",
  "archived",
] as const satisfies readonly EstimateStatus[];

const ESTIMATE_STATUS_SET = new Set<string>(ESTIMATE_STATUS_VALUES);

export function isEstimateStatus(value: string): value is EstimateStatus {
  return ESTIMATE_STATUS_SET.has(value);
}

/** What is said of an estimate: its stored status, or the client's refusal and the end of its validity, on the portal. */
export type EstimateState = EstimateStatus | "rejected" | "expired";

/**
 * The one word and the one tint of each state, everywhere: agreed with « le devis ». The tint is a `Badge` variant.
 * Show it with `EstimateStatusBadge`; in a sentence, `estimateStatusLabel(status).toLowerCase()`.
 */
export const ESTIMATE_STATES = {
  draft: { label: "Brouillon", variant: "neutral" },
  sending: { label: "Envoi en cours", variant: "warning" },
  sent: { label: "Envoyé", variant: "info" },
  accepted: { label: "Accepté", variant: "success" },
  rejected: { label: "Refusé", variant: "danger" },
  expired: { label: "Expiré", variant: "danger" },
  archived: { label: "Archivé", variant: "neutral" },
} as const satisfies Record<EstimateState, { label: string; variant: string }>;

/** « Envoyé »: the word of a state. */
export function estimateStatusLabel(status: EstimateState): string {
  return ESTIMATE_STATES[status].label;
}
