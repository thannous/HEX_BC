/**
 * A text searched as it is written with `ilike`: « 50% », « K_Tuy » and « A\B » mean exactly these characters.
 * PostgREST turns « * » into « % » whatever precedes it: it stands for any one character here, never for more.
 */
export function ilikeLiteral(text: string) {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`).replaceAll("*", "_");
}

/**
 * The conditions « one of these columns matches the pattern » of an `or` filter. The pattern is quoted for PostgREST, so
 * that « Robinet d'arrêt (laiton), DN 20 » stays one value instead of breaking the filter.
 */
export function orIlike(columns: readonly string[], pattern: string) {
  const value = `"${pattern.replace(/[\\"]/g, (character) => `\\${character}`)}"`;
  return columns.map((column) => `${column}.ilike.${value}`).join(",");
}
