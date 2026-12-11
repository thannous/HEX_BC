/**
 * A file whose read sheet gives no line has nothing to map: the import is refused with this reason instead of becoming
 * a completed import of 0 lines (N13). The browser shows it as the server gives it.
 */
export const EMPTY_IMPORT_MESSAGE =
  "Le fichier ne contient aucune ligne à importer : le tableau lu est vide ou n'a que sa ligne d'en-tête. Vérifiez que le fichier contient les lignes à importer, puis importez-le de nouveau.";
