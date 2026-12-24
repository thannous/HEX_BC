const EXPONENT = /(?<![\p{L}\d])([cdkm]?m)([23])(?![\p{L}\d])/giu;

/**
 * A stored unit as it is read on screen: « m2 » is « m² », « h/m3 » is « h/m³ », any other unit is unchanged. For
 * reading only: an input, a datalist, an export and an e-mail keep the stored code.
 */
export function displayUnit(unit: string | null | undefined): string {
  return (unit ?? "").replace(EXPONENT, (_, metre: string, power: string) => `${metre}${power === "2" ? "²" : "³"}`);
}
