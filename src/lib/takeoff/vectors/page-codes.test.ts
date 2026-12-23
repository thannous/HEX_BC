import { describe, expect, it } from "vitest";

import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { mergeTextLines, readMergedLabelBlocks } from "@/lib/takeoff/vectors/labels";
import { namePageCodes } from "@/lib/takeoff/vectors/page-codes";

// « REC » is the return of the hot water at one design office, and recovered or recycled water at another. Ways it could
// be misread, written before the code:
// - it names a network on a page that says it is another water, or that says nothing at all;
// - it is read in a word, in a note, or in a pipe hot water does not run in (a PVC drain);
// - its legend says so in another way than « REC : … »: the words before the code, in brackets, or in a column further off;
// - the page already prints the return of the hot water under its usual name, « REC » being something else then;
// - it is lost on the page whose legend defines it, or whose pipes leave no doubt.
// Every label is fictional.

const line = (str: string, x: number, y: number): VectorText => ({ str, x, y, width: 0.5 * 8 * str.length, height: 8, angle: 0 });
const column = (texts: readonly string[], x = 100) => texts.map((str, index) => line(str, x, 100 + 60 * index));

/** The network, or the unknown fluid, of each « REC » label of a page. */
function read(labels: readonly string[], others: readonly VectorText[] = []) {
  const lines = mergeTextLines([...column(labels), ...others]);
  return namePageCodes(readMergedLabelBlocks(lines, { air: true }), lines).filter((block) => block.text.startsWith("REC"))
    .map(({ label }) => label.network ?? label.unlistedFluid);
}

const HOT = "ECS - Cuivre DN 28";
const RETURN = "REC - Cuivre DN 18";

describe("codes only their page can read", () => {
  it("reads « REC » as the return of the hot water beside labelled hot water pipes", () => {
    expect(read([HOT, RETURN, "REC-Lot2 - Inox 316L DN 18"])).toEqual(["RECS", "RECS"]);
  });

  it("keeps it a fluid to ask about where the page gives no reason, has its own return, or draws another pipe", () => {
    expect(read(["EF - Cuivre DN 28", RETURN])).toEqual(["REC"]);
    expect(read([HOT, "RECS - Cuivre DN 16", RETURN])[1]).toBe("REC");
    expect(read([HOT, "REC - PVC DN 100"])).toEqual(["REC"]);
    // Neither a size nor a material: no pipe's label.
    expect(read([HOT, "REC - Voir détail"])).toEqual([]);
  });

  it("follows what the page writes beside the code, whatever its pipes say", () => {
    const beside = (text: string) => [line("REC", 700, 500), line(text, 740, 500)];
    expect(read(["EF - Cuivre DN 28", RETURN], [line("REC : retour ECS", 700, 500)])).toEqual(["RECS"]);
    expect(read(["EF - Cuivre DN 28", RETURN], beside("Bouclage eau chaude"))).toEqual(["RECS"]);
    expect(read([HOT, RETURN], [line("REC : eau de récupération", 700, 500)])).toEqual(["REC"]);
    expect(read([HOT, RETURN], beside("Eau recyclée"))).toEqual(["REC"]);
    // A label printed on two lines, or its sub-network alone, defines nothing.
    expect(read([HOT, RETURN], [line("REC-Nord", 700, 500), line("REC - Inox", 700, 700)])).toEqual(["RECS"]);
  });

  it("reads a legend however it is laid out", () => {
    const row = (left: string, right: string, gap: number) => [line(left, 700, 500), line(right, 700 + 4 * left.length + gap, 500)];
    for (const legend of [[line("Eau recyclée (REC)", 700, 500)], [line("Eau recyclée : REC", 700, 500)], [line("Réseau REC : eau de récupération", 700, 500)],
      [line("REC (eau de pluie)", 700, 500)], row("Eau recyclée", "REC", 40), row("Eau recyclée", "REC", 300), row("REC", "Eau recyclée", 300)]) {
      expect(read([HOT, RETURN], legend)).toEqual(["REC"]);
    }
    for (const legend of [[line("Retour ECS (REC)", 700, 500)], [line("Réseau REC : bouclage ECS", 700, 500)], row("Retour ECS", "REC", 40), row("REC", "Retour ECS", 300),
      // The next column of the legend is another code's.
      [line("EF", 600, 500), line("Eau froide", 620, 500), line("REC", 700, 500), line("Retour ECS", 730, 500)]]) {
      expect(read(["EF - Cuivre DN 28", RETURN], legend)).toEqual(["RECS"]);
    }
  });

  it("takes a note, or what else is written on the row of a code, for no definition", () => {
    for (const note of [[line("Colonne REC", 700, 500)], [line("REC", 700, 500), line("Local technique", 1100, 500)], [line("REC", 700, 500), line("ECS - Cuivre DN 22", 760, 500)]]) {
      expect(read([HOT, RETURN], note)).toEqual(["RECS"]);
    }
  });
});
