/**
 * The bases of measurement a template line states (« base de mesure »): the wording of the shipped plumbing template
 * (plumbing-template.ts), and the one a line read from a spreadsheet gets from its unit when the file gives none.
 */
import { normalizeTakeoffDpgfUnit } from "./dpgf-unit";

export const PIPE_BASIS = "Longueur suivant l’axe du réseau";
export const INSULATION_BASIS = "Longueur de canalisation à calorifuger";
export const COUNT_BASIS = "Comptage des éléments distincts";
export const SURFACE_BASIS = "Surface";

/**
 * The base a unit implies, read as the takeoff reads units (`normalizeTakeoffDpgfUnit`): a length for ml, m and the
 * « mètre linéaire » spellings, a count for u (pce, unité…) and ens, a surface for m². Null for any other unit, a lot
 * or a forfait among them, and for none.
 */
export function measurementBasisFromUnit(unit: string | null | undefined): string | null {
  switch (normalizeTakeoffDpgfUnit(unit)) {
    case "ml": return PIPE_BASIS;
    case "u": case "ens": return COUNT_BASIS;
    case "m2": return SURFACE_BASIS;
    default: return null;
  }
}
