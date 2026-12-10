import { offerLimitRubric } from "@/lib/estimates/commercial-document-text";
import { readOfferReserve } from "@/lib/estimates/offer-choice";
import { OFFER_LIMITS_MAX_LENGTH } from "@/lib/estimates/provisional-quantity";
import { ESTIMATE_V3_STATUS_DOCUMENT_LABELS } from "@/lib/estimates/v3-document-presentation";

/**
 * Rappel des lignes « Pour mémoire », « Non chiffrée » (réservées) et « Hors lot » dans les précisions de l'offre :
 * la mention reste sur la ligne, dans sa rubrique du devis, et la page « Conditions, précisions et accord » la redit
 * sous « Non compris ». Le texte inséré est éditable et figé à l'émission comme le reste des précisions.
 */

export const OFFER_LIMITS_NON_COMPRIS_HEADING = "Non compris";

/** Une ligne à rappeler : son titre et l'intitulé que le client lit à la place du montant. */
export type ExclusionRecallLine = { id: string; title: string; statusLabel: string };

type RecallSourceLine = { id: string; item_type?: string | null; pricing_status?: string | null; offer_choice?: unknown; title?: string | null };

/**
 * Les lignes « Pour mémoire » et « Hors lot », et les « Non chiffrée » qui partent avec une réserve écrite (une
 * « Non chiffrée » sans réserve est à classer et ne part pas). Moteur 3 seulement : l'appelant ne passe que ses lignes.
 */
export function listExclusionRecallLines(items: readonly RecallSourceLine[]): ExclusionRecallLine[] {
  return items.flatMap((item): ExclusionRecallLine[] => {
    if (item.item_type !== "line") return [];
    const status = item.pricing_status;
    const recalled = status === "for_memory" || status === "out_of_scope"
      || (status === "not_priced" && readOfferReserve(item) !== null) ? status : null;
    if (recalled === null) return [];
    return [{ id: item.id, title: item.title?.trim() || "Sans titre", statusLabel: ESTIMATE_V3_STATUS_DOCUMENT_LABELS[recalled] }];
  });
}

/** Le texte comme la recherche le lit : NFC, minuscules, toute suite de blancs (retours à la ligne compris) en une espace. */
function comparable(text: string | null | undefined): string {
  return (text ?? "").normalize("NFC").toLocaleLowerCase("fr-FR").replace(/\s+/gu, " ").trim();
}

/** Si les précisions citent déjà le titre de la ligne, où que ce soit et quelle que soit la casse. */
export function isRecalledInLimits(exclusions: string | null | undefined, title: string): boolean {
  const needle = comparable(title);
  return needle.length > 0 && comparable(exclusions).includes(needle);
}

/** La puce d'une ligne rappelée : « - Réseaux sous dallage (Hors lot) ». */
export function exclusionRecallBullet(line: ExclusionRecallLine): string {
  return `- ${line.title.replace(/\s+/gu, " ").trim()} (${line.statusLabel})`;
}

export type ExclusionRecallPlan = {
  /** Le texte avec les puces manquantes, ou le texte d'origine quand rien ne manque ou que le rappel ne tient pas. */
  text: string;
  /** Les lignes que les précisions ne citent pas encore. */
  missing: ExclusionRecallLine[];
  /** Caractères en trop par rapport aux 5 000 des précisions (0 quand le rappel tient). */
  overflow: number;
};

/**
 * Ajoute les puces des lignes que les précisions ne citent pas encore à la fin de la rubrique « Non compris », ou,
 * sans cette rubrique, ouvre « Non compris » à la fin du texte. Rien n'est réécrit ni retiré ; quand le résultat
 * dépasse la limite des précisions, rien n'est inséré (jamais de troncature) et `overflow` dit de combien.
 */
export function planExclusionRecall(
  exclusions: string | null | undefined,
  lines: readonly ExclusionRecallLine[],
): ExclusionRecallPlan {
  const current = exclusions ?? "";
  const missing = lines.filter((line) => !isRecalledInLimits(current, line.title));
  if (missing.length === 0) return { text: current, missing, overflow: 0 };
  const bullets = missing.map(exclusionRecallBullet);
  const rows = current.trimEnd().length > 0 ? current.trimEnd().split(/\r\n|\r|\n/u) : [];
  const heading = rows.findIndex((row) => offerLimitRubric(row) === OFFER_LIMITS_NON_COMPRIS_HEADING);
  let next: string[];
  if (heading === -1) {
    next = rows.length > 0 ? [...rows, "", OFFER_LIMITS_NON_COMPRIS_HEADING, ...bullets] : [OFFER_LIMITS_NON_COMPRIS_HEADING, ...bullets];
  } else {
    // La rubrique court jusqu'à la rubrique suivante ; les puces vont après sa dernière ligne écrite.
    const following = rows.findIndex((row, index) => index > heading && offerLimitRubric(row) !== null);
    let end = (following === -1 ? rows.length : following) - 1;
    while (end > heading && rows[end]!.trim().length === 0) end -= 1;
    next = [...rows.slice(0, end + 1), ...bullets, ...rows.slice(end + 1)];
  }
  const text = next.join("\n");
  const overflow = Math.max(0, text.length - OFFER_LIMITS_MAX_LENGTH);
  return overflow > 0 ? { text: current, missing, overflow } : { text, missing, overflow: 0 };
}
