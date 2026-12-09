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

export function countLinesWithoutReferencePrice(
  items: ReadonlyArray<{ linked_article?: AssemblyLinkedArticle | null }>
) {
  return items.filter((item) => item.linked_article && !item.linked_article.has_reference_price).length;
}
