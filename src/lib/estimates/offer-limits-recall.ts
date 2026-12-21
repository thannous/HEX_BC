import { splitBasis } from "@/lib/estimates/offer-basis";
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

/** Les lignes du texte, chacune avec la position de sa fin (avant son retour à la ligne). */
function textLines(text: string): { text: string; end: number }[] {
  const lines: { text: string; end: number }[] = [];
  const pattern = /([^\r\n]*)(\r\n|\r|\n|$)/gu;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    lines.push({ text: match[1]!, end: match.index + match[1]!.length });
    if (match[2] === "") break;
  }
  return lines;
}

/**
 * Si les précisions citent déjà le titre de la ligne, quelle que soit la casse, en mots entiers (« Dépose » ne cite pas
 * « Pose »). La recherche se fait rubrique par rubrique, sans enjamber un sous-titre, et ignore la rubrique
 * « Compris » : une ligne hors lot citée parmi ce qui est compris n'est pas rappelée.
 */
export function isRecalledInLimits(exclusions: string | null | undefined, title: string): boolean {
  const needle = comparable(title);
  if (needle.length === 0) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u");
  const segments: { rubric: string | null; lines: string[] }[] = [{ rubric: null, lines: [] }];
  for (const line of textLines(splitBasis(exclusions).limits)) {
    const rubric = offerLimitRubric(line.text);
    if (rubric === null) segments.at(-1)!.lines.push(line.text);
    else segments.push({ rubric, lines: [] });
  }
  return segments.some((segment) => segment.rubric !== "Compris" && pattern.test(comparable(segment.lines.join("\n"))));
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
 * sans cette rubrique, ouvre « Non compris » après le dernier texte écrit. Rien n'est réécrit ni retiré : le texte
 * d'origine est gardé tel quel autour de l'insertion (retours à la ligne et lignes vides de fin compris), et deux
 * lignes de même titre et de même statut donnent une seule puce. Quand le résultat dépasse la limite des précisions,
 * rien n'est inséré (jamais de troncature) et `overflow` dit de combien.
 */
export function planExclusionRecall(
  exclusions: string | null | undefined,
  lines: readonly ExclusionRecallLine[],
): ExclusionRecallPlan {
  const current = exclusions ?? "";
  const seen = new Set<string>();
  const missing = lines.filter((line) => {
    const key = `${comparable(line.title)}\u0000${line.statusLabel}`;
    if (seen.has(key) || isRecalledInLimits(current, line.title)) return false;
    seen.add(key);
    return true;
  });
  if (missing.length === 0) return { text: current, missing, overflow: 0 };
  const eol = /\r\n/u.test(current) ? "\r\n" : /\r/u.test(current) ? "\r" : "\n";
  const bullets = missing.map(exclusionRecallBullet).join(eol);
  const rows = textLines(current);
  const heading = rows.findIndex((row) => offerLimitRubric(row.text) === OFFER_LIMITS_NON_COMPRIS_HEADING);
  let at: number;
  let insert: string;
  if (heading === -1) {
    // Après le dernier texte écrit : les blancs de fin restent après la rubrique ouverte.
    at = current.trimEnd().length;
    insert = `${at > 0 ? eol + eol : ""}${OFFER_LIMITS_NON_COMPRIS_HEADING}${eol}${bullets}`;
  } else {
    // La rubrique court jusqu'à la rubrique suivante ; les puces vont après sa dernière ligne écrite.
    const following = rows.findIndex((row, index) => index > heading && offerLimitRubric(row.text) !== null);
    let last = (following === -1 ? rows.length : following) - 1;
    while (last > heading && rows[last]!.text.trim().length === 0) last -= 1;
    at = rows[last]!.end;
    insert = `${eol}${bullets}`;
  }
  const text = current.slice(0, at) + insert + current.slice(at);
  const overflow = Math.max(0, splitBasis(text).limits.length - OFFER_LIMITS_MAX_LENGTH);
  return overflow > 0 ? { text: current, missing, overflow } : { text, missing, overflow: 0 };
}
