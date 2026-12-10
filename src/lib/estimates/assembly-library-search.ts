/**
 * The search of the ouvrage library, shared by its list (listEstimateAssemblies), the « Ajouter un ouvrage » picker
 * and the kit export of the MergeOne workbook: an ouvrage matches when its name, its description or its code
 * contains the text, whatever the case.
 *
 * The value is quoted for PostgREST, so that a dimension such as « 18,0x1,0 » or « DN50 (2") » stays one condition
 * of the `or` filter instead of breaking it. « % » is dropped (it would match anything); « _ » is kept, as a code
 * such as « K_TuyI4LseDi_15 » holds it, and only widens the match by one character.
 */
export function assemblyLibrarySearchFilter(search: string): string | null {
  const term = search.trim().replace(/%/g, "").replace(/[\\"]/g, (character) => `\\${character}`);
  if (!term) return null;
  const pattern = `"%${term}%"`;
  return [`name.ilike.${pattern}`, `description.ilike.${pattern}`, `reference_code.ilike.${pattern}`].join(",");
}
