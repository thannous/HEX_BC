/**
 * The search of the ouvrage library, shared by its list (listEstimateAssemblies), the « Ajouter un ouvrage » picker
 * and the kit export of the MergeOne workbook: an ouvrage matches when its name, its description or its code
 * contains the text, literally and whatever the case.
 *
 * The text is matched as a case-insensitive regular expression (PostgREST `imatch`, PostgreSQL `~*`) with every
 * special character escaped, so that « 50% », « K_Tuy », « A*B » or « A\B » mean exactly these characters (`ilike`
 * would read « % », « _ » and « * » as wildcards). The value is then quoted for PostgREST, so that a dimension such
 * as « 18,0x1,0 » or « DN50 (2") » stays one condition of the `or` filter instead of breaking it.
 */
export function assemblyLibrarySearchFilter(search: string): string | null {
  const text = search.trim();
  if (!text) return null;
  const literal = text.replace(/[\\^$.|?*+()[\]{}]/g, (character) => `\\${character}`);
  const quoted = `"${literal.replace(/[\\"]/g, (character) => `\\${character}`)}"`;
  return [`name.imatch.${quoted}`, `description.imatch.${quoted}`, `reference_code.imatch.${quoted}`].join(",");
}
