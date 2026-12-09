/**
 * Textes de la proposition commerciale (PDF du devis émis) tirés de la seule copie client figée : aucune donnée
 * vivante, aucune date courante. Partagés par le rendu PDF et ses tests.
 */

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const dateFormatter = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

/**
 * `JJ/MM/AAAA` d'une date `AAAA-MM-JJ`, recopiée chiffre à chiffre (année sur quatre chiffres, même avant l'an 100),
 * ou d'un instant, lu en UTC.
 */
export function formatOfferDate(value: string): string {
  const date = ISO_DATE.exec(value);
  if (date) return `${date[3]}/${date[2]}/${date[1]}`;
  return dateFormatter.format(new Date(value));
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
 * Ligne d'en-tête des pages après la couverture : « Offre <référence> – Version <n> – <date> – <chantier> ». Les
 * retours à la ligne du nom deviennent des espaces : l'en-tête tient sur une ligne.
 */
export function offerRunningHeader(input: {
  estimateReference: string | null;
  versionNumber: number;
  dateDevis: string;
  projectName: string;
}): string {
  return [input.estimateReference ? `Offre ${input.estimateReference}` : "Offre", `Version ${input.versionNumber}`,
    formatOfferDate(input.dateDevis), input.projectName.replace(/\s+/gu, " ").trim()].join(" – ");
}

export type OfferLimitBlock = { kind: "bullet" | "paragraph"; text: string };

const BULLET = /^\s*[-•*]\s+/u;

/**
 * Précisions et limites de prestation : une ligne qui commence par « - », « • » ou « * » devient une puce, toute
 * autre ligne un paragraphe ; les lignes vides séparent seulement.
 */
export function offerLimitBlocks(text: string): OfferLimitBlock[] {
  return text.split(/\r\n|\r|\n/u).flatMap((line): OfferLimitBlock[] => {
    if (line.trim().length === 0) return [];
    if (BULLET.test(line)) {
      const item = line.replace(BULLET, "").trim();
      return item ? [{ kind: "bullet", text: item }] : [];
    }
    return [{ kind: "paragraph", text: line.trim() }];
  });
}
