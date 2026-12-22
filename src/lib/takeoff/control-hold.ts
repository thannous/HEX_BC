import { asRecord } from "@/lib/value-guards";

// Persisted exclusion reason. Kept in sync with takeoff_hold_interrupted_control.
export const CONTROL_HOLD = "Contrôle indépendant à reprendre sur cet ouvrage.";

export const ITEM_CHECK_LABEL = {
  running: "Contrôle IA en cours",
  matched: "Contrôle concordant",
  different: "Écart détecté",
  uncertain: "Preuve insuffisante",
  failed: "Contrôle IA interrompu",
} as const;

export function isControlPending(item: { is_excluded: boolean; exclusion_reason?: string | null }) {
  return item.is_excluded && item.exclusion_reason === CONTROL_HOLD;
}

export function interruptedControl(metadata: unknown) {
  const reason = asRecord(metadata)?.interrupted_control;
  return typeof reason === "string" && reason.trim() ? reason : null;
}

/** The independent control of this item is still to settle: held out of the takeoff, or interrupted and not verified since. */
export function awaitsControl(item: { is_excluded: boolean; is_verified: boolean; exclusion_reason?: string | null; metadata?: unknown }) {
  return isControlPending(item) || (!item.is_excluded && !item.is_verified && interruptedControl(item.metadata) !== null);
}

export const CONTROL_REQUIRED = "Contrôlez et justifiez cet ouvrage dans Suivi des analyses avant de l’inclure.";
export const CONTROL_PENDING = "Avant de clôturer ce métré, traitez les ouvrages en attente dans Suivi des analyses et validez les quantités corrigées dans la revue.";
