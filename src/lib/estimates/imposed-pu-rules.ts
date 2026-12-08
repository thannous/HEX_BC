/**
 * PU imposé (décision du 08/12/2026) : une ligne qui quitte « Chiffrée » perd son PU imposé, pour de bon ; chiffrée de
 * nouveau, elle revient au PU calculé. Règle unique de l'écriture (normalizeV3ItemWrite, préparation du lot), de
 * l'éditeur (ligne affichée, ligne attendue en base) et du déclencheur derive_estimate_item_v3_columns.
 */
export function applyImposedPuStatusRule<T extends { pricing_status?: string | null; imposed_pu_ht_cents?: number | null }>(
  line: T
): T {
  if ((line.pricing_status ?? "priced") === "priced" || line.imposed_pu_ht_cents == null) return line;
  return { ...line, imposed_pu_ht_cents: null };
}
