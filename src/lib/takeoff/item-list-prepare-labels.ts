import type { ItemListPrepareReason } from "./item-list-sources-server";

/** What a DPGF of the dossier still needs before the list of items can be read from it. */
export const ITEM_LIST_PREPARE_LABELS: Record<ItemListPrepareReason, string> = {
  document_without_import: "DPGF à préparer : la pièce du dossier n’est pas encore importée.",
  import_in_progress: "DPGF à préparer : l’import est en cours.",
  import_failed: "DPGF à préparer : l’import a échoué, importez de nouveau la DPGF.",
  mapping_missing: "DPGF à préparer : choisissez les colonnes de l’import.",
  mapping_draft: "DPGF à préparer : la correspondance des colonnes n’est pas validée.",
  rows_incomplete: "DPGF à préparer : les lignes de l’import sont incomplètes.",
  rows_unattested: "DPGF à préparer : des lignes de l’import n’ont pas de correspondance.",
  document_mismatch: "DPGF à préparer : l’import ne correspond plus à la pièce du dossier.",
};
