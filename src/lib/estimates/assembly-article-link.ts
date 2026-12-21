/**
 * An ouvrage line of the library may be linked to an article (estimate_assembly_items.product_id, 20261210045335).
 * The database prices a linked line at its article's current reference price; these helpers say what the screens
 * show of that article and which lines are « sans prix de référence ».
 */

import { isRecord } from "@/lib/value-guards";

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
  reference_transport_mode?: string | null;
  has_reference_price: boolean;
  is_active: boolean;
};

export type AssemblyLinkedArticleRow = ArticleReferencePriceFields & {
  reference_transport_mode?: string | null;
  id: string;
  reference: string | null;
  designation: string;
  unit: string | null;
  is_active: boolean;
};

export const ASSEMBLY_LINKED_ARTICLE_COLUMNS =
  "id, reference, designation, unit, unit_price_cents, reference_price_validation_id, reference_transport_mode, is_active";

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
    reference_transport_mode: row.reference_transport_mode,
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
    isRecord(metadata) &&
    metadata.article_to_choose === true
  );
}

export function countLinesWithoutReferencePrice(items: ReadonlyArray<CountedLine>) {
  return items.filter((item) =>
    (item.linked_article && !item.linked_article.has_reference_price) || isArticleToChooseLine(item)
  ).length;
}

/**
 * Kits, lot 0 (20261210045340): an article carries default laying values (products.labor_hours_per_unit,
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
 * the hours were rounded or the quantity is zero with positive hours per unit. The line keeps its hours per unit
 * (withLineHoursPerUnit), which a v3 estimate takes at insertion.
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

/** Explain the zero total for a line with a recorded rate in the ouvrage editor and size variants. */
export function roundedLaborHoursNote(hoursPerUnit: number, quantity: number) {
  const { inexact } = laborHoursForQuantity(hoursPerUnit, quantity);
  return inexact && quantity === 0
    ? "Avec une quantité nulle, le temps de pose total est de 0 h. Les heures par unité sont conservées."
    : null;
}

/**
 * An ouvrage line keeps in source_metadata.hours_per_unit the hours per unit its hours come from, as the kits import
 * does: h_mo, three decimals, may only round them (0,13 h × 0,15 = 0,0195 h, kept as 0,020 h). Inserted into an
 * engine 3 estimate, the line takes them while they still give its hours (materialize_estimate_assembly_tree).
 */
export const LINE_HOURS_PER_UNIT_KEY = "hours_per_unit";

export function readLineHoursPerUnit(sourceMetadata: Record<string, unknown>, quantity: number, hours: number) {
  const kept = sourceMetadata[LINE_HOURS_PER_UNIT_KEY];
  if (typeof kept !== "number" || !Number.isFinite(kept) || kept < 0 || Math.round(kept * 10000) / 10000 !== kept) {
    return null;
  }
  return laborHoursForQuantity(kept, quantity).hours === hours ? kept : null;
}

export function withLineHoursPerUnit(sourceMetadata: Record<string, unknown>, hoursPerUnit: number) {
  return { ...sourceMetadata, [LINE_HOURS_PER_UNIT_KEY]: hoursPerUnit };
}
