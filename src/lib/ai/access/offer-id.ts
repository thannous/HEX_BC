import { createHash } from "node:crypto";

/** An opaque, stable reference to the facts shown with an offer: any change of one of them changes it. */
export function opaqueOfferId(facts: readonly unknown[]): string {
  const hash = createHash("sha256").update(JSON.stringify(facts)).digest("hex");
  return [hash.slice(0, 8), hash.slice(8, 12), "8" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
}
