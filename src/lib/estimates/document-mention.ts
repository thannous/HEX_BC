import { DESIGN_TOKENS } from "@/lib/design-tokens";
import type { EstimateLinePricingStatus } from "@/lib/units/normalize";
import { POSE_ONLY_MENTION } from "./line-nature";
import { ESTIMATE_V3_STATUS_DOCUMENT_LABELS } from "./v3-document-presentation";

export const SUPPLY_ONLY_MENTION = "FOURNITURE SEULE";
export const SUPPLY_ONLY_PREFIX = `${SUPPLY_ONLY_MENTION} - `;

/** Palette sur papier blanc commune au PDF, à l'aperçu et au portail. */
export const DOCUMENT_MENTIONS = {
  supply_only: {
    label: SUPPLY_ONLY_MENTION, color: DESIGN_TOKENS.estimateFo,
    backgroundColor: DESIGN_TOKENS.estimateFoBg, borderColor: DESIGN_TOKENS.estimateFoEdge,
  },
  pose_only: {
    label: POSE_ONLY_MENTION, color: DESIGN_TOKENS.estimateMo,
    backgroundColor: DESIGN_TOKENS.estimateMoBg, borderColor: DESIGN_TOKENS.estimateMoEdge,
  },
  for_memory: {
    label: ESTIMATE_V3_STATUS_DOCUMENT_LABELS.for_memory.toUpperCase(), color: DESIGN_TOKENS.estimateMemo,
    backgroundColor: DESIGN_TOKENS.estimateMemoBg, borderColor: DESIGN_TOKENS.estimateMemoEdge,
  },
  out_of_scope: {
    label: ESTIMATE_V3_STATUS_DOCUMENT_LABELS.out_of_scope.toUpperCase(), color: DESIGN_TOKENS.estimateExcluded,
    backgroundColor: DESIGN_TOKENS.estimateExcludedBg, borderColor: DESIGN_TOKENS.estimateExcludedEdge,
  },
};

export type DocumentMention = keyof typeof DOCUMENT_MENTIONS;

/** Une nuance déjà saisie reste dans le libellé, sans la déduire du DN ou de l'usage. */
export function steelGradeParts(title: string) {
  const match = /\bP\d{3}TR[12]\b/u.exec(title);
  return match && {
    before: title.slice(0, match.index), grade: match[0], after: title.slice(match.index + match[0].length),
  };
}

// Ne retirer qu'une mention autonome du même type. « Socle béton hors lot »
// et « La pose seule du ballon comprend ... » font partie du descriptif.
const markers = {
  pose_only: /^pose\s+seule$/iu,
  for_memory: /^(?:pour\s+m[ée]moire|PM)$/iu,
  out_of_scope: /^hors\s+lot$/iu,
};

function withoutMarker(title: string, mention: DocumentMention) {
  if (mention === "supply_only") return title.slice(SUPPLY_ONLY_PREFIX.length);
  const marker = markers[mention];
  const parts = title.split(/(\s*[,;:·|‐‑‒–—―]\s*|\s+-\s+)/u);
  for (let i = parts.length - 1; i >= 0; i -= 2) {
    if (marker.test(parts[i].trim())) parts.splice(Math.max(0, i - 1), 2);
  }
  // Les anciennes impressions pouvaient ajouter la mention après le titre sans séparateur.
  const text = parts.join("").trim();
  return mention === "pose_only" ? text.replace(/\s+POSE SEULE$/u, "") : text;
}

/**
 * La nature interne supply_only est aussi celle des lignes vierges. Seul un
 * préfixe explicite dans la désignation commerciale v3 engage la fourniture
 * seule. Le texte reste lisible dans le contrat figé et les exports simples.
 */
export function documentLine(title: string, status: EstimateLinePricingStatus | undefined, poseOnly: boolean) {
  const note = status === "for_memory" || status === "out_of_scope";
  const supply = status !== undefined && title.startsWith(SUPPLY_ONLY_PREFIX) && title.length > SUPPLY_ONLY_PREFIX.length;
  const mention: DocumentMention | undefined = note ? status : poseOnly ? "pose_only" : supply ? "supply_only" : undefined;
  return {
    mention,
    title: mention ? withoutMarker(title, mention) : title,
    emptyCell: note ? "" : "-",
    unpricedTotal: status && !note ? ESTIMATE_V3_STATUS_DOCUMENT_LABELS[status] : "-",
  };
}
