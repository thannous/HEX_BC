/** The worker's automatic exclusion; a reviewer's own reason is a decision, never reopened as an alternative. */
export const VECTOR_ITEM_EXCLUSION_REASON = "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut.";

/**
 * The exclusion of an air duct's length (lot 1 of the air ducts, docs/metier/regles-metre.md « Gaines d’air »): measured
 * on the plan as evidence, never selected, matched to a poste, included nor sent to an estimate. No alternative either.
 */
export const AIR_DUCT_EXCLUSION_REASON = "Gaine d’air mesurée sur le plan, en preuve seulement : elle ne rejoint pas encore le devis.";

/** The category of an air duct's length (vectors/items.ts), kept in the line's metadata, which no edit changes. */
export const AIR_DUCT_CATEGORY = "gaine d’air (lecture vectorielle, en preuve)";

/** Why such a line is neither included nor accepted (the item patch refuses it, the targeted review says it). */
export const AIR_DUCT_EVIDENCE_PATCH_ERROR =
  "Cette gaine d’air est mesurée en preuve seulement : elle ne peut encore être ni incluse au métré ni acceptée.";

/** What the name of a length a card alone proposes says last (vectors/items.ts), until a person includes it. */
export const PROPOSED_EXTENT = "Proposé par l’IA, à vérifier";

/** The name of a line a person includes: what a card proposed is decided, and the DPGF and the estimate look for its plain name. */
export function includedDesignation(designation: string) {
  const said = ` · ${PROPOSED_EXTENT}`;
  return designation.endsWith(said) ? designation.slice(0, -said.length) : designation;
}

/** Whether a line is an air duct's evidence, by the category written with it (never by its reason, which an edit may change). */
export function isAirDuctEvidence(item: { metadata?: unknown }) {
  const metadata = item.metadata as { category?: unknown; vector?: unknown } | null | undefined;
  return Boolean(metadata?.vector) && metadata?.category === AIR_DUCT_CATEGORY;
}

export function isUnselectedVectorReading(item: {
  is_excluded?: boolean; is_verified?: boolean; exclusion_reason?: string | null; metadata?: unknown;
}): boolean {
  if (!item.is_excluded || item.is_verified || item.exclusion_reason !== VECTOR_ITEM_EXCLUSION_REASON) return false;
  const metadata = item.metadata as { vector?: { kind?: unknown } } | null | undefined;
  return metadata?.vector?.kind === "network" || metadata?.vector?.kind === "insulation";
}
