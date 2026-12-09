/**
 * Textes de la proposition commerciale (PDF du devis émis) tirés de la seule copie client figée : aucune donnée
 * vivante, aucune date courante. Partagés par le rendu PDF et ses tests.
 */

const DAY_MS = 86_400_000;
const dateFormatter = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

/** `JJ/MM/AAAA` d'une date `AAAA-MM-JJ` (ou d'un instant), lue en UTC. */
export function formatOfferDate(value: string): string {
  return dateFormatter.format(new Date(value));
}

/** Date limite de validité `AAAA-MM-JJ` : date du devis + validité en jours, en UTC (sans heure d'été ni fuseau). */
export function offerValidUntil(dateDevis: string, validiteJours: number): string {
  const [year, month, day] = dateDevis.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + validiteJours * DAY_MS).toISOString().slice(0, 10);
}

/** Ligne d'en-tête des pages après la couverture : « Offre <référence> – Version <n> – <date> – <chantier> ». */
export function offerRunningHeader(input: {
  estimateReference: string | null;
  versionNumber: number;
  dateDevis: string;
  projectName: string;
}): string {
  return [input.estimateReference ? `Offre ${input.estimateReference}` : "Offre", `Version ${input.versionNumber}`,
    formatOfferDate(input.dateDevis), input.projectName].join(" – ");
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
