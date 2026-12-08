/**
 * The columns of a spreadsheet of item template lines (« gabarit de postes ») and what each one holds: recognised from
 * the French headings an estimator writes, as the DPGF import recognises its own (`dpgfColumnRole`), then corrected by
 * the member column by column. A column of quantities or prices is recognised only to be ignored: a template carries
 * neither.
 */
import { dpgfColumnRole } from "@/lib/imports/dpgf-column-role";
import { resolveHeaderRowIndex } from "@/lib/imports/header-row";

export const ITEM_TEMPLATE_COLUMN_ROLES = [
  "family", "familyId", "lineId", "reference", "label", "unit", "basis",
  "network", "material", "diameter", "convention", "scope", "synonyms",
] as const;
export type ItemTemplateColumnRole = (typeof ITEM_TEMPLATE_COLUMN_ROLES)[number];

/** The role names, in the words of the export's headings (`ITEM_TEMPLATE_EXPORT_HEADERS`) and of the editor. */
export const ITEM_TEMPLATE_COLUMN_LABELS: Record<ItemTemplateColumnRole, string> = {
  family: "Famille",
  familyId: "ID famille",
  lineId: "ID poste",
  reference: "Référence",
  label: "Désignation",
  unit: "Unité",
  basis: "Base de mesure",
  network: "Réseau",
  material: "Matériau",
  diameter: "DN",
  convention: "Convention",
  scope: "Périmètre",
  synonyms: "Synonymes",
};

/** A column's role, `null` when it is ignored; `priced` marks an ignored column of quantities or prices. */
export type ItemTemplateColumn = { index: number; heading: string; role: ItemTemplateColumnRole | null; priced: boolean };

function folded(heading: string) {
  return heading.replace(/[Øø⌀]/g, " diametre ").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}

const PATTERNS: ReadonlyArray<[ItemTemplateColumnRole, RegExp]> = [
  ["familyId", /^(id|identifiant|code) (de la |de )?famille$/],
  ["lineId", /^(id|identifiant|code) (du |de )?poste$/],
  ["family", /^(familles?|famille de postes|chapitres?)$/],
  ["reference", /^(references?|ref|ref bible|reference bible|id bible|id kit|id article|code|code kit|code article|code bible|kit)$/],
  ["label", /^(designations?|libelles?|intitules?|postes?|description|ouvrages?)$/],
  ["unit", /^(u|unites?|udm|unite de mesure|unite attendue)$/],
  ["basis", /^(base|base de mesure|base de metre|mode de metre|regle de metre)$/],
  ["network", /^(reseaux?|fluides?)$/],
  ["material", /^(materiaux?|materiau|matieres?)$/],
  ["diameter", /^(dn|diametres?|dimensions?|calibre)$/],
  ["convention", /^conventions?$/],
  ["scope", /^(perimetres?|portee)$/],
  ["synonyms", /^(synonymes?|autres noms|alias)$/],
];

/** What a heading names, or null; `priced` for a heading of quantities or prices. */
export function itemTemplateColumnRole(heading: string): { role: ItemTemplateColumnRole | null; priced: boolean } {
  const text = folded(heading);
  if (!text) return { role: null, priced: false };
  const match = PATTERNS.find(([, pattern]) => pattern.test(text));
  if (match) return { role: match[0], priced: false };
  const dpgf = dpgfColumnRole(heading);
  if (dpgf === "description") return { role: "label", priced: false };
  if (dpgf === "unit") return { role: "unit", priced: false };
  const priced = dpgf === "quantity" || dpgf === "unit-price" || dpgf === "total"
    || /^(prix|pu|p u|montant|cout|debourse|total|qte|quantite|quantites)( |$)/.test(text);
  return { role: null, priced };
}

export const cellText = (value: unknown) => value === null || value === undefined ? "" : String(value).trim();

/**
 * The columns of a heading row, each with the role its heading names; a role goes to its first column only, the
 * others are ignored until the member chooses.
 */
export function guessItemTemplateColumns(headings: readonly unknown[]): ItemTemplateColumn[] {
  const taken = new Set<ItemTemplateColumnRole>();
  return headings.map((cell, index) => {
    const heading = cellText(cell);
    const { role, priced } = itemTemplateColumnRole(heading);
    if (!role || taken.has(role)) return { index, heading, role: null, priced };
    taken.add(role);
    return { index, heading, role, priced };
  });
}

/** The column `index` takes `role` (null: ignored); a column that held the same role is ignored from then on. */
export function assignItemTemplateColumn(columns: readonly ItemTemplateColumn[], index: number, role: ItemTemplateColumnRole | null) {
  return columns.map((column) => column.index === index ? { ...column, role }
    : role && column.role === role ? { ...column, role: null } : column);
}

const recognised = (row: readonly unknown[]) => guessItemTemplateColumns(row).filter((column) => column.role).length;

/**
 * The row of headings, as a 0-based index of the matrix: the one the member names (1-based), else the one among the
 * first 30 whose headings name the most roles with a designation among them, else the repo's heading detection.
 */
export function itemTemplateHeaderRowIndex(matrix: readonly (readonly unknown[])[], headerRowNumber?: number | null) {
  if (headerRowNumber) return resolveHeaderRowIndex(matrix as unknown[][], { headerRowNumber });
  let best = -1;
  let bestCount = 0;
  matrix.slice(0, 30).forEach((row, index) => {
    const columns = guessItemTemplateColumns(row ?? []);
    if (!columns.some((column) => column.role === "label")) return;
    const count = recognised(row ?? []);
    if (count > bestCount) [best, bestCount] = [index, count];
  });
  return best >= 0 ? best : resolveHeaderRowIndex(matrix as unknown[][]);
}
