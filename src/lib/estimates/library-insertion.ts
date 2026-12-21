import { templateHoursWithoutQuantityMessage } from "@/lib/estimates/estimate-template-helpers";
import { badRequest, internalError } from "@/lib/http/api-response";
import type { Database } from "@/types/database";

export type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"] & {
  labor_role_atelier_id?: string | null;
  labor_role_chantier_id?: string | null;
};

export function readInsertionReceipt(value: unknown): EstimateItemRow[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw internalError("Reçu d’insertion incomplet.");
  }
  const receipt = value as { items?: unknown; count?: unknown };
  if (!Array.isArray(receipt.items) || !Number.isSafeInteger(receipt.count) ||
    receipt.count !== receipt.items.length || receipt.items.some(item =>
      !item || typeof item !== "object" || typeof item.id !== "string") ||
    new Set(receipt.items.map(item => item.id)).size !== receipt.items.length) {
    throw internalError("Reçu d’insertion incomplet ou incohérent.");
  }
  return receipt.items as EstimateItemRow[];
}

// Lot 2, sous-lot 2.8 (rules 3 and 5, P-12): the named refusals of M6 reach the user with the line named.
const V3_ENTRY_REFUSALS: Record<string, (title: string) => string> = {
  ESTIMATE_V3_TEMPLATE_HOURS_WITHOUT_QUANTITY: templateHoursWithoutQuantityMessage,
  ESTIMATE_V3_ASSEMBLY_HOURS_WITHOUT_QUANTITY: (title) =>
    `Le composant « ${title} » porte des heures sans quantité par défaut : un chiffrage moteur 3 stocke des heures par unité. Renseignez sa quantité par défaut dans l'ouvrage.`,
  ESTIMATE_V3_ASSEMBLY_HOURS_PER_UNIT_INEXACT: (title) =>
    `Les heures du composant « ${title} » divisées par sa quantité par défaut ne tombent pas juste à quatre décimales : un chiffrage moteur 3 les stockerait arrondies. Ajustez ses heures ou sa quantité par défaut dans l'ouvrage.`,
};

/** Le refus nommé d'une erreur SQL de M6, ou `null` pour une autre erreur ; partagé avec l'application d'un métré (M2). */
export function describeV3EntryRefusal(error: { message?: string | null; details?: string | null }) {
  const describe = error.message ? V3_ENTRY_REFUSALS[error.message] : undefined;
  if (!describe) return null;
  const title = error.details?.trim() || "sans titre";
  return { code: error.message!, title, message: describe(title) };
}

export function throwNamedV3EntryRefusal(error: { message?: string | null; details?: string | null }) {
  const refusal = describeV3EntryRefusal(error);
  if (refusal) throw badRequest(refusal.message, { title: refusal.title }, refusal.code);
}
