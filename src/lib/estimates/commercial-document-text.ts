/**
 * Textes de la proposition commerciale (PDF du devis émis) tirés de la seule copie client figée : aucune donnée
 * vivante, aucune date courante. Partagés par le rendu PDF et ses tests.
 */

import { frenchDateOnly } from "@/lib/date-only";
import { PRELIMINARY_LABEL, PRELIMINARY_STATUS } from "./preliminary";

const DAY_MS = 86_400_000;
const dateFormatter = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

/**
 * `JJ/MM/AAAA` d'une date `AAAA-MM-JJ`, recopiée chiffre à chiffre (année sur quatre chiffres, même avant l'an 100),
 * ou d'un instant, lu en UTC.
 */
export function formatOfferDate(value: string): string {
  return frenchDateOnly(value) ?? dateFormatter.format(new Date(value));
}

/**
 * Date limite de validité `AAAA-MM-JJ` : date du devis + validité en jours, en UTC (sans heure d'été ni fuseau).
 * `null` quand la fin tombe hors des dates sur quatre chiffres : le document imprime alors la durée en jours.
 */
export function offerValidUntil(dateDevis: string, validiteJours: number): string | null {
  const [year, month, day] = dateDevis.split("-").map(Number);
  // setUTCFullYear et non Date.UTC, qui lit les années 0 à 99 comme 1900 à 1999.
  const start = new Date(0);
  start.setUTCFullYear(year, month - 1, day);
  const end = new Date(start.getTime() + validiteJours * DAY_MS);
  if (Number.isNaN(end.getTime())) return null;
  const endYear = end.getUTCFullYear();
  if (endYear < 0 || endYear > 9999) return null;
  return [String(endYear).padStart(4, "0"), String(end.getUTCMonth() + 1).padStart(2, "0"),
    String(end.getUTCDate()).padStart(2, "0")].join("-");
}

/**
 * Ligne d'en-tête des pages après la couverture : « Offre <référence> - Version <n> - <date> - <chantier> ». Les
 * retours à la ligne du nom deviennent des espaces : l'en-tête tient sur une ligne.
 */
export function offerRunningHeader(input: {
  estimateReference: string | null;
  versionNumber: number;
  dateDevis: string;
  projectName: string;
  preliminary?: boolean;
}): string {
  const label = input.preliminary ? PRELIMINARY_LABEL : "Offre";
  const reference = input.estimateReference ? `${label} ${input.estimateReference}` : label;
  return [reference, `Version ${input.versionNumber}`, input.preliminary ? PRELIMINARY_STATUS : formatOfferDate(input.dateDevis),
    input.projectName.replace(/\s+/gu, " ").trim()].join(" - ");
}

export type OfferLimitBlock = { kind: "heading" | "bullet" | "paragraph"; text: string };

/** Les trois rubriques de la page « Conditions, précisions & accord », dans leur ordre d'impression. */
export const OFFER_LIMIT_RUBRICS = ["Conditions", "Compris", "Non compris"] as const;
export type OfferLimitRubric = (typeof OFFER_LIMIT_RUBRICS)[number];

const BULLET = /^\s*[-•*]\s+/u;
const RUBRIC_LINE = /^\s*(conditions|compris|non\s+compris)\s*:?\s*$/iu;

/**
 * La rubrique qu'une ligne des précisions ouvre : la ligne ne contient que son nom, en majuscules ou non, suivi ou non
 * de « : » (« Non compris », « NON COMPRIS : »). Toute autre ligne n'ouvre rien.
 */
export function offerLimitRubric(line: string): OfferLimitRubric | null {
  const match = RUBRIC_LINE.exec(line);
  if (!match) return null;
  const name = match[1].toLowerCase().replace(/\s+/gu, " ");
  return OFFER_LIMIT_RUBRICS.find((rubric) => rubric.toLowerCase() === name) ?? null;
}

/**
 * Précisions et limites de prestation : une ligne qui ne contient qu'une rubrique (« Conditions », « Compris »,
 * « Non compris ») devient un sous-titre, une ligne qui commence par « - », « • » ou « * » une puce, toute autre ligne
 * un paragraphe ; les lignes vides séparent seulement.
 */
export function offerLimitBlocks(text: string): OfferLimitBlock[] {
  return text.split(/\r\n|\r|\n/u).flatMap((line): OfferLimitBlock[] => {
    if (line.trim().length === 0) return [];
    const rubric = offerLimitRubric(line);
    if (rubric) return [{ kind: "heading", text: rubric }];
    if (BULLET.test(line)) {
      const item = line.replace(BULLET, "").trim();
      return item ? [{ kind: "bullet", text: item }] : [];
    }
    return [{ kind: "paragraph", text: line.trim() }];
  });
}

/** Only explicitly labelled opening lines move to the cover. Never infer terms from prices or read live history. */
export function offerSections(text: string) {
  const lines = text.split(/\r\n?|\n/u);
  const summary: string[] = [];
  const history: string[] = [];
  let start = 0;
  for (const line of lines) {
    const match = /^(Résumé|Historique)\s*:\s*(\S.*)$/iu.exec(line.trim());
    if (!match) break;
    (match[1].toLowerCase() === "résumé" ? summary : history).push(match[2]);
    start++;
  }
  const remaining = lines.slice(start).join("\n").trim();
  // Only a short, single final line can join the unbreakable totals card.
  const delay = /(?:^|\n)délai d['’]exécution *: *([^\n]{1,160})$/iu.exec(remaining);
  return { summary, history, delay: delay?.[1], body: delay ? remaining.slice(0, delay.index).trimEnd() : remaining };
}

export function commercialBlocks(text: string) {
  let extras = false;
  return offerLimitBlocks(text).map((block) => {
    if (block.kind === "heading") extras = false;
    if (block.kind !== "paragraph") return block;
    const heading = /^(Généralités|Périmètre et limites|Limites générales|Limites particulières|Travaux supplémentaires)\s*:?$/iu.exec(block.text);
    if (heading) {
      extras = heading[1].toLowerCase() === "travaux supplémentaires";
      return { kind: "heading" as const, text: heading[1] };
    }
    const rate = extras && /^([^|]+?)\s*\|\s*([^|]+)$/u.exec(block.text);
    if (rate && /^\d[\d .\u00a0\u202f]*(?:,\d+)?\s*(?:€|EUR)?\s*HT(?:\s*\/\s*(?:h|heure|jour))?$/iu.test(rate[2])) return { kind: "rate" as const, text: rate[1], amount: rate[2] };
    return block;
  });
}
