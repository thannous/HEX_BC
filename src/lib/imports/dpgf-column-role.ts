export type DpgfColumnRole = "description" | "unit" | "quantity" | "unit-price" | "total" | "other";

/** Recognize printed French DPGF column roles while retaining the original heading as the import field. */
export function dpgfColumnRole(label: string): DpgfColumnRole {
  const s = label.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/^(designations?|descriptions?|descriptif|libelles?|ouvrages?|nature des (travaux|ouvrages)|intitules?|prestations?)(\b|$)/.test(s)) return "description";
  if (/^(u|unite|udm|unite de mesure|unites)$/.test(s)) return "unit";
  if (/^(q|qte|qtes|qt|quantite|quantites|quant)(\b|$)/.test(s)) return "quantity";
  if (/^(prix unitaire|prix unit|p unitaire|pu|p u|cout unitaire)(\b|$)/.test(s)) return "unit-price";
  if (/^(prix total|montant|total|p t|pt)(\b|$)/.test(s)) return "total";
  return "other";
}

/** A heading line of a DPGF table: a designation beside a quantity, a unit price or a total. */
export function isDpgfHeading(headings: readonly string[]): boolean {
  const roles = headings.map(dpgfColumnRole);
  return roles.includes("description") && roles.some((role) => role === "quantity" || role === "unit-price" || role === "total");
}
