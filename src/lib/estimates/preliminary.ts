import { splitBasis, withBasis } from "./offer-basis";

// The opt-in is part of the existing, versioned public text. Detect only the complete
// standalone notice, never a keyword in a client's name, document list or other exclusion.
export const PRELIMINARY_TITLE = "PRÉCHIFFRAGE SANS VALEUR CONTRACTUELLE";
export const PRELIMINARY_TEXT = "Cette estimation indicative ne nous engage pas. L’établissement d’un devis ferme nécessite une étude plus approfondie.";
const notice = PRELIMINARY_TITLE + "\n" + PRELIMINARY_TEXT;

// Display copy stays independent of the exact, versioned opt-in above.
export const COMMERCIAL_TITLE = "Proposition commerciale";
export const PRELIMINARY_LABEL = "Préchiffrage";
export const PRELIMINARY_STATUS = "Document non contractuel";
export const PRELIMINARY_DOCUMENT_TEXT =
  "Cette estimation ne nous engage pas.\nNous réaliserons une étude plus complète avant de vous remettre un devis ferme.";

export function estimateDocumentTitle(preliminary: boolean, templateA = false) {
  if (templateA && preliminary) return PRELIMINARY_LABEL;
  return preliminary ? `${COMMERCIAL_TITLE} - ${PRELIMINARY_LABEL}` : COMMERCIAL_TITLE;
}

export function preliminaryOffer(value?: string | null) {
  const { references, limits } = splitBasis(value);
  const normalized = limits.replaceAll("\r\n", "\n");
  const preliminary = normalized === notice || normalized.startsWith(notice + "\n");
  const body = preliminary ? normalized.slice(notice.length).replace(/^\n\n?/u, "") : limits;
  return { preliminary, limits: body, references };
}

export function withPreliminary(references: string[], limits: string, preliminary: boolean) {
  return withBasis(references, preliminary ? notice + (limits ? "\n\n" + limits : "") : limits);
}

export function togglePreliminary(value?: string | null) {
  const { preliminary, limits, references } = preliminaryOffer(value);
  return withPreliminary(references, limits, !preliminary);
}
