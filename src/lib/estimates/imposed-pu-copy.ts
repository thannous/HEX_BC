/**
 * PU imposé : textes d'interface écrits hors d'un composant (actions de la grille, résumé de la reprise des prix). Le
 * catalogue lit ces constantes (scripts/i18n/catalogue-inputs.cjs) ; l'appelant les traduit par `uiString` et remplit
 * leurs champs `{…}`.
 */
export const PU_COLUMN_WRITE_REFUSAL_LABEL =
  "PU HT : la colonne n'est ni collée ni recopiée. Saisissez le PU à imposer dans sa cellule.";
export const PRICE_REUSE_ONE_IMPOSED_LABEL = "{count} PU imposé au PU de la référence.";
export const PRICE_REUSE_MANY_IMPOSED_LABEL = "{count} PU imposés au PU de la référence.";
