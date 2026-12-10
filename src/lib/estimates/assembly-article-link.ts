/**
 * An ouvrage line of the library may be linked to an article (estimate_assembly_items.product_id, 20261209220109).
 * The database prices a linked line at its article's current reference price; these helpers say what the screens
 * show of that article and which lines are « sans prix de référence ».
 */

export type ArticleReferencePriceFields = {
  unit_price_cents: number;
  reference_price_validation_id: string | null;
};

/** The article of a linked ouvrage line, as the editor and the library show it. */
export type AssemblyLinkedArticle = {
  id: string;
  reference: string | null;
  designation: string;
  unit: string | null;
  unit_price_cents: number;
  has_reference_price: boolean;
  is_active: boolean;
};

export type AssemblyLinkedArticleRow = ArticleReferencePriceFields & {
  id: string;
  reference: string | null;
  designation: string;
  unit: string | null;
  is_active: boolean;
};

export const ASSEMBLY_LINKED_ARTICLE_COLUMNS =
  "id, reference, designation, unit, unit_price_cents, reference_price_validation_id, is_active";

/** Same rule as the Produits page: 0 € without a validation is no price; a validated 0 € is one. */
export function hasArticleReferencePrice(article: ArticleReferencePriceFields) {
  return article.unit_price_cents !== 0 || Boolean(article.reference_price_validation_id);
}

export function toAssemblyLinkedArticle(row: AssemblyLinkedArticleRow): AssemblyLinkedArticle {
  return {
    id: row.id,
    reference: row.reference?.trim() || null,
    designation: row.designation,
    unit: row.unit,
    unit_price_cents: row.unit_price_cents,
    has_reference_price: hasArticleReferencePrice(row),
    is_active: row.is_active,
  };
}

type CountedLine = {
  linked_article?: AssemblyLinkedArticle | null;
  product_id?: string | null;
  unit_cost_ht_cents?: number | null;
  source_metadata?: unknown;
};

/**
 * A free line at 0 € that a size variant left « à choisir » (assembly-dimension-variants.ts): no article was found for
 * it. It counts « sans prix de référence » until it is linked to an article or given a cost.
 */
export function isArticleToChooseLine(item: CountedLine) {
  const metadata = item.source_metadata;
  return (
    !item.product_id &&
    (item.unit_cost_ht_cents ?? 0) === 0 &&
    Boolean(metadata) && typeof metadata === "object" && !Array.isArray(metadata) &&
    (metadata as Record<string, unknown>).article_to_choose === true
  );
}

export function countLinesWithoutReferencePrice(items: ReadonlyArray<CountedLine>) {
  return items.filter((item) =>
    (item.linked_article && !item.linked_article.has_reference_price) || isArticleToChooseLine(item)
  ).length;
}

/**
 * Kits, lot 0 (20261209233000): an article carries default laying values (products.labor_hours_per_unit,
 * labor_role_id, default_k_fo, default_k_mo; null = not filled). An ouvrage line copies them when it is linked to
 * the article and keeps them editable: a copy at link, not followed like the reference price.
 */
export type ArticleLayingValues = {
  labor_hours_per_unit: number | null;
  labor_role_id: string | null;
  default_k_fo: number | null;
  default_k_mo: number | null;
};

function readLayingNumber(value: unknown) {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/** Reads the laying values of a catalogue row (the search returns every column of the article). */
export function readArticleLayingValues(row: Record<string, unknown>): ArticleLayingValues {
  const roleId = typeof row.labor_role_id === "string" && row.labor_role_id.trim() !== "" ? row.labor_role_id : null;
  return {
    labor_hours_per_unit: readLayingNumber(row.labor_hours_per_unit),
    labor_role_id: roleId,
    default_k_fo: readLayingNumber(row.default_k_fo),
    default_k_mo: readLayingNumber(row.default_k_mo),
  };
}

/**
 * The hours of a line for its quantity: hours per unit (4 decimals, as a v3 line) × quantity (3 decimals), kept at
 * the three decimals of estimate_assembly_items.h_mo, computed on integers as the kits import does. `inexact` says
 * the hours were rounded (or lost with a zero quantity): a v3 estimate then refuses to insert the ouvrage
 * (ESTIMATE_V3_ASSEMBLY_HOURS_PER_UNIT_INEXACT) until the line is corrected.
 */
export function laborHoursForQuantity(hoursPerUnit: number, quantity: number) {
  const tenThousandths = BigInt(Math.round(Math.max(hoursPerUnit, 0) * 10000));
  const thousandths = BigInt(Math.round(Math.max(quantity, 0) * 1000));
  const product = tenThousandths * thousandths;
  // BigInt(): the project targets ES2017, without bigint literals.
  const remainder = product % BigInt(10000);
  const rounded = product / BigInt(10000) + (remainder * BigInt(2) >= BigInt(10000) ? BigInt(1) : BigInt(0));
  return {
    hours: Number(rounded) / 1000,
    inexact: remainder !== BigInt(0) || (thousandths === BigInt(0) && tenThousandths > BigInt(0)),
  };
}

/**
 * What a line says when laborHoursForQuantity rounded its hours: the hours per unit it really keeps (h_mo / quantity),
 * which is what an estimate reads. Null when nothing was rounded. Shared by the ouvrage editor and the size variants.
 */
export function roundedLaborHoursNote(hoursPerUnit: number, quantity: number) {
  const { hours, inexact } = laborHoursForQuantity(hoursPerUnit, quantity);
  if (!inexact) return null;
  if (quantity === 0) return "Quantité 0 : le temps de pose de l’article n’est pas repris.";
  const format = (value: number) => value.toLocaleString("fr-FR", { maximumFractionDigits: 4 });
  return `Temps MO arrondi au millième d’heure : ${format(hours / quantity)} h par unité au lieu de ${format(hoursPerUnit)}. Ajustez la quantité ou les heures.`;
}
