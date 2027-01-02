import { POSE_ONLY_MENTION } from "./line-nature";
import { ESTIMATE_V3_STATUS_DOCUMENT_LABELS } from "./v3-document-presentation";
import type { EstimateLinePricingStatus } from "@/lib/units/normalize";

/** Couleurs d'impression sur papier blanc, dont l'ambre de la colonne MO. */
export const DOCUMENT_MENTIONS = {
  pose_only: { label: POSE_ONLY_MENTION, color: "#92400e" },
  for_memory: { label: ESTIMATE_V3_STATUS_DOCUMENT_LABELS.for_memory.toUpperCase(), color: "#475569" },
  out_of_scope: { label: ESTIMATE_V3_STATUS_DOCUMENT_LABELS.out_of_scope.toUpperCase(), color: "#b42318" },
};

export type DocumentMention = keyof typeof DOCUMENT_MENTIONS;

// Ne retirer qu'une mention autonome du même type. « Socle béton hors lot »
// et « La pose seule du ballon comprend ... » font partie du descriptif.
const markers = {
  pose_only: /^pose\s+seule$/iu,
  for_memory: /^(?:pour\s+m[ée]moire|PM)$/iu,
  out_of_scope: /^hors\s+lot$/iu,
};

function withoutMarker(title: string, mention: DocumentMention) {
  const marker = markers[mention];
  const parts = title.split(/(\s*[,;:·|‐‑‒–—―]\s*|\s+-\s+)/u);
  for (let i = parts.length - 1; i >= 0; i -= 2) {
    if (marker.test(parts[i].trim())) parts.splice(Math.max(0, i - 1), 2);
  }
  // Les anciennes impressions pouvaient ajouter la mention après le titre sans séparateur.
  const text = parts.join("").trim();
  return mention === "pose_only" ? text.replace(/\s+POSE SEULE$/u, "") : text;
}

/** Le statut commercial prime sur la nature de pose. Aucun montant ni mot du titre ne décide de la mention. */
export function documentLine(title: string, status: EstimateLinePricingStatus | undefined, poseOnly: boolean) {
  const note = status === "for_memory" || status === "out_of_scope";
  const mention: DocumentMention | undefined = note ? status : poseOnly ? "pose_only" : undefined;
  return {
    mention,
    title: mention ? withoutMarker(title, mention) : title,
    emptyCell: note ? "" : "-",
    unpricedTotal: status && !note ? ESTIMATE_V3_STATUS_DOCUMENT_LABELS[status] : "-",
  };
}
