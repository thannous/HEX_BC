import type { UndoImportResult } from "@/lib/catalogue/import-review-contract";

/**
 * What the undo of an import removed and gave back, in the sentence the import screen and the products page show.
 * Kept apart from the import panel so the products page's banner does not load the panel.
 */

/** What the undo of a template import does, asked before it runs. */
export const TEMPLATE_UNDO_WARNING = "Ce que l’import a créé est supprimé, ce qu’il a modifié retrouve ses valeurs. Si un article a servi ou changé depuis, rien n’est annulé.";
/** The same for a MergeOne workbook, which also writes tariffs and assemblies. */
export const MERGEONE_UNDO_WARNING = "Ce que l’import a créé est supprimé, ce qu’il a modifié retrouve ses valeurs. Si une ligne a servi ou changé depuis, rien n’est annulé.";

const formatCount = (value: number) => value.toLocaleString("fr-FR");
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** What the undo of a template import removed and gave back. */
export function templateUndoSummary({ deleted, restored = 0, deleted_prices: prices = 0 }: UndoImportResult) {
  const parts = [`${formatCount(deleted)} ${plural(deleted, "article supprimé", "articles supprimés")}`];
  if (restored > 0) parts.push(`${formatCount(restored)} ${plural(restored, "article remis", "articles remis")} à leurs valeurs précédentes`);
  if (prices > 0) parts.push(`${formatCount(prices)} ${plural(prices, "tarif supprimé", "tarifs supprimés")}`);
  return `Import annulé : ${parts.join(", ")}.`;
}

/** What the undo of a MergeOne workbook import removed and gave back. */
export function mergeOneUndoSummary(result: UndoImportResult) {
  const parts: string[] = [];
  const add = (count: number | undefined, one: string, many: string) => {
    if (count && count > 0) parts.push(`${formatCount(count)} ${plural(count, one, many)}`);
  };
  add(result.deleted, "article supprimé", "articles supprimés");
  add(result.restored, "article remis à ses valeurs précédentes", "articles remis à leurs valeurs précédentes");
  add(result.deleted_prices, "tarif supprimé", "tarifs supprimés");
  add(result.restored_prices, "tarif remis à ses valeurs précédentes", "tarifs remis à leurs valeurs précédentes");
  add(result.deleted_kits, "ouvrage supprimé", "ouvrages supprimés");
  add(result.restored_kits, "ouvrage remis à ses valeurs précédentes", "ouvrages remis à leurs valeurs précédentes");
  return parts.length > 0 ? `Import annulé : ${parts.join(", ")}.` : "Import annulé.";
}
