import { describe, expect, it } from "vitest";

import {
  matchPriceReuseLines,
  type PriceReuseReferenceLine,
  type PriceReuseTargetLine,
} from "@/lib/estimates/price-reuse-matching";

/*
 * Ways the designation matcher can fail, written before the matcher (AGENTS.md, isolated test):
 * 1. Another diameter, insulation thickness, wall thickness, length or pressure class is proposed as the same
 *    article (DN32 for DN40, 54x30 for 54x40, PN10 for PN16): a wrong price that looks identical.
 * 2. The same article written differently (accents, apostrophes, « DN 32 »/« DN32 », « 22x1,2 »/« 22x1.2 »,
 *    « × », « Ø »/« diam. », « ép. 13 mm »/« epaisseur 13mm », word order, plural) is not recognised.
 * 3. A different grade, number of ways or material (304L/316L, 2/3 voies, Kooltherm/laine) is called identical.
 * 4. A price per m² is proposed for a line in ml.
 * 5. Two different reference prices for the same designation (GT and distribution) are silently collapsed.
 * 6. The same price repeated in several sections is reported as a conflict.
 * 7. A line that omits a dimension stated by the reference is called identical.
 * 8. An unpriced reference line (« compris », PM) becomes a price source.
 * 9. Unbounded or unstable candidate lists (ties resolved differently between calls).
 * 10. Empty designations crash or match everything.
 * 11. Words that change the article are dropped as noise: location (« sous »/« sur » dalle), single letters (M/F, classe
 *     A/B, courbe C/D, H07V-U/K, 304L), so a different article is called identical (independent review, 31/10/2026).
 * 12. Order-sensitive numbers are compared as a set: a fraction 3/4 for 1/2, a labelled H 600 L 1000 for H 1000 L 600.
 */

let sequence = 0;
const target = (title: string, unitCode: string | null = "u", sectionPath: string[] = ["PLOMBERIE"]): PriceReuseTargetLine => ({
  id: `t${++sequence}`, title, unitCode, sectionPath,
});
const reference = (id: string, title: string, options: { unit?: string | null; section?: string[]; priced?: boolean; priceKey?: string } = {}):
  PriceReuseReferenceLine => ({
  id, title, unitCode: options.unit === undefined ? "u" : options.unit, sectionPath: options.section ?? ["REFERENCE"],
  priced: options.priced ?? true, priceKey: options.priceKey ?? id,
});
const matchOne = (line: PriceReuseTargetLine, references: PriceReuseReferenceLine[]) =>
  matchPriceReuseLines({ targets: [line], references })[0];

describe("price reuse designation matching", () => {
  it.each([
    ["1/2 x 3/4", "3/4 x 1/2"],
    ["Raccord réduit 1/2 x 3/4 MF", "Raccord réduit 3/4 x 1/2 MF"],
    ["Raccord 1/2 x 3/4 M/F", "Raccord 3/4 x 1/2 F/M"],
  ])("keeps the ambiguous pair %s and %s reviewable both ways", (a, b) => {
    for (const [title, source] of [[a, b], [b, a]]) {
      const match = matchOne(target(title), [reference("r1", source)]);
      expect(match).toMatchObject({
        status: "to_review", proposedReferenceId: "r1", candidates: [{ referenceId: "r1", exact: false }],
      });
    }
  });

  // Controlled plumbing corpus, fixed before correcting the matcher. No human equivalence labels.
  it.each([
    ["separate pairs MF/FM", "Raccord réduit 1/2 x 3/4 M/F", "Raccord réduit 1/2 x 3/4 F/M", "to_review"],
    ["compact pair MF/FM", "Raccord réduit 1/2 x 3/4 MF", "Raccord réduit 1/2 x 3/4 FM", "to_review"],
    ["compact mixed gender even when repeated", "Raccord réduit 1/2 x 3/4 MF", "Raccord réduit 1/2 x 3/4 MF", "to_review"],
    ["punctuation after pair", "Raccord réduit DN20x32, serti", "Raccord réduit DN 20 × 32, serti", "identical"],
    ["reversed pair before punctuation", "Réduction DN20 × DN32, à sertir", "Réduction DN32 × DN20, à sertir", "new"],
    ["tank capacity L", "Ballon 304 L", "Ballon 304 litres", "to_review"],
    ["vessel capacity L", "Cuve 316 L", "Cuve 316 litres", "to_review"],
    ["marked grade on a vessel", "Cuve inox 316L 500 litres", "Cuve inox 304L 500 litres", "new"],
    ["compact DN pair", "Raccord réduit DN 20 x 32", "Raccord réduit DN20x32", "identical"],
    ["repeated DN marker", "Raccord réduit DN 20 × DN 32", "Raccord réduit DN20x32", "identical"],
    ["different second DN", "Raccord réduit DN 20 x 32", "Raccord réduit DN20x40", "new"],
    ["reversed DN pair", "Raccord réduit DN20x32", "Raccord réduit DN32x20", "new"],
    ["tee DN", "Té DN20x32x25", "Té DN20 × DN32 × DN25", "identical"],
    ["different tee branch DN", "Té DN20x32x25", "Té DN20x25x32", "new"],
    ["bare L grades", "Tube 316L DN20", "Tube 304L DN20", "new"],
    ["bare and marked grade", "Tube 316L DN20", "Tube inox 316L DN20", "to_review"],
    ["diameter and labelled length", "Tube Ø304 L 600", "Tube Ø304 L600", "identical"],
    ["measured millimetres", "Tube 304 mm", "Tube 316 mm", "new"],
    ["same DN", "Vanne DN 32", "Vanne DN32", "identical"],
    ["different DN", "Vanne DN40", "Vanne DN32", "new"],
    ["same grade", "Tube inox 316L DN20", "DN20 Tube inox 316 L", "identical"],
    ["different grade", "Tube inox 316L DN20", "Tube inox 304L DN20", "new"],
    ["missing grade", "Tube inox DN20", "Tube inox 304L DN20", "to_review"],
    ["different wall", "Tube inox 304L 22x1,5", "Tube inox 304L 22x1,2", "new"],
    ["missing article", "DN 20", "DN20", "to_review"],
    ["swapped ends", "Raccord réduit 1/2 M x 3/4 F", "Raccord réduit 3/4 M x 1/2 F", "new"],
    ["mixed inch tails", "Raccord 1 1/2 M x 1/2 F", "Raccord 1/2 M x 1 1/2 F", "new"],
    ["quoted mixed inches", 'Raccord 1"1/2 M x 1/2 F', "Raccord 1/2 M x 1 1/2 F", "new"],
    ["vulgar fractions", "Raccord 1½ M x ¾ F", 'Raccord 3/4 F x 1"1/2 M', "identical"],
    ["metric m", "Flexible 1/2 m", 'Flexible mâle 1/2"', "to_review"],
    ["only DN with separator", "DN 20 x DN 32", "DN20 x DN32", "to_review"],
    ["only unit suffix", "DN32 mm", "DN 32 mm", "to_review"],
    ["only numeric suffix", "DN 20/32", "DN20/32", "to_review"],
    ["tee count", "Té réduit M1/2 x F3/4 x F3/4", "Té réduit M1/2 x M1/2 x F3/4", "new"],
    ["tee branch assignment", "Té réduit M1/2 x F3/4 x F1/4", "Té réduit M1/2 x F1/4 x F3/4", "to_review"],
    ["grade before tube size", "Tube inox 316 L 22x1,2", "Tube inox 316L 22x1,2", "identical"],
    ["compact grade", "Tube INOX316L DN20", "Tube inox 316L DN20", "identical"],
    ["grade after DN", "Tube inox DN20 316L", "Tube inox 316L DN20", "identical"],
    ["same ends reversed", "Raccord réduit 1/2 M x 3/4 F", "Raccord réduit 3/4 F x 1/2 M", "identical"],
    ["incomplete ends", "Raccord réduit 1/2 x 3/4", "Raccord réduit 1/2 M x 3/4 F", "to_review"],
  ])("%s: %s vs %s", (_label, line, source, expected) => {
    expect(matchOne(target(line), [reference("r1", source)]).status).toBe(expected);
  });

  it.each([
    ["Vanne d'arret RBS DN 32", "Vanne d'arrêt RBS DN32"],
    ["DN20 - Tube inox 304L serti 22x1,2", "Tube inox 304L serti DN20 22x1.2"],
    ["Tube cuivre diam. 22 x 1 calorifugé epaisseur 13mm", "Tube cuivre Ø22x1 calorifugé ép. 13 mm"],
    ["Calorifuge INSUL-TUBE Ø22x19mm - DN20", "calorifuge insul tube Ø 22 × 19 mm DN 20"],
    ["Vannes d'arrêt DN40", "Vanne d'arrêt DN40"],
    ["Tuyaux PVC DN100 EU", "Tuyau PVC DN 100 EU"],
  ])("recognises « %s » as the reference article « %s »", (line, referenceTitle) => {
    const match = matchOne(target(line), [reference("r1", referenceTitle)]);
    expect([match.status, match.proposedReferenceId]).toEqual(["identical", "r1"]);
  });

  it.each([
    ["Vanne d'arrêt RBS DN40", "Vanne d'arrêt RBS DN32"],
    ["Calorifuge laine nu 54x40mm - DN50", "Calorifuge laine nu 54x30mm - DN50"],
    ["DN25 - Tube inox 304L serti 28x1,2", "DN25 - Tube inox 304L serti 28x1,5"],
    ["Flexible nu DN20 lg500 mm", "Flexible nu DN20 lg300 mm"],
    ["Robinet à soupape PN16 DN50", "Robinet à soupape PN10 DN50"],
    ["Calorifuge laine ép. 30 mm DN50", "Calorifuge laine ép. 40 mm DN50"],
    ["Raccord laiton mâle 1/2", "Raccord laiton mâle 3/4"],
    ["Trappe de visite H 600 L 1000", "Trappe de visite H 1000 L 600"],
  ])("never proposes « %s » the price of « %s »", (line, referenceTitle) => {
    const match = matchOne(target(line), [reference("r1", referenceTitle)]);
    expect([match.status, match.candidates]).toEqual(["new", []]);
  });

  it.each([
    ["Tube inox 316L serti DN20", "Tube inox 304L serti DN20"],
    ["Vanne 3 voies DN20", "Vanne 2 voies DN20"],
    ["Calorifuge Kooltherm Ø54x30mm - DN50", "Calorifuge laine nu 54x30mm - DN50"],
    ["Pose sous dalle tube PER 16", "Pose sur dalle tube PER 16"],
    ["Raccord M/F laiton 15x21", "Raccord F/F laiton 15x21"],
    ["Tube PVC classe A DN100", "Tube PVC classe B DN100"],
    ["Câble H07V-U 1,5 mm", "Câble H07V-K 1,5 mm"],
    ["Disjoncteur courbe C 16A", "Disjoncteur courbe D 16A"],
    ["Tube inox 304L serti DN20", "Tube inox 304 serti DN20"],
  ])("does not call « %s » identical to « %s »", (line, referenceTitle) => {
    expect(matchOne(target(line), [reference("r1", referenceTitle)]).status).not.toBe("identical");
  });

  it("keeps a different material apart instead of proposing it", () => {
    const match = matchOne(target("Calorifuge Kooltherm Ø54x30mm - DN50"), [reference("r1", "Calorifuge laine nu 54x30mm - DN50")]);
    expect(match.status).toBe("new");
  });

  it("requires the same unit and names the reference unit otherwise", () => {
    const match = matchOne(target("Calorifuge laine nu 54x30mm - DN50", "ml"),
      [reference("r1", "Calorifuge laine nu 54x30mm - DN50", { unit: "m2" })]);
    expect([match.status, match.candidates]).toEqual(["new", []]);
    expect(match.notes.join(" ")).toContain("m2");
  });

  it("does not reuse a price for a line without unit", () => {
    expect(matchOne(target("Vanne d'arrêt RBS DN32", null), [reference("r1", "Vanne d'arrêt RBS DN32")]).status).toBe("new");
  });

  it("asks for review when the reference prices the same article twice, proposing the closest section", () => {
    const match = matchOne(target("Purgeur + vanne", "u", ["PLOMBERIE", "Gaine technique"]), [
      reference("distribution", "Purgeur + vanne", { section: ["EAU CHAUDE - Distribution"], priceKey: "a" }),
      reference("gaine", "Purgeur + vanne", { section: ["EAU CHAUDE - Gaine technique (GT)"], priceKey: "b" }),
    ]);
    expect([match.status, match.proposedReferenceId]).toEqual(["to_review", "gaine"]);
    expect(match.candidates.map((candidate) => candidate.referenceId)).toEqual(["gaine", "distribution"]);
    expect(match.notes.join(" ")).toContain("Plusieurs prix");
  });

  it("treats the same price repeated in several sections as one article", () => {
    const match = matchOne(target("Purgeur + vanne"), [
      reference("first", "Purgeur + vanne", { section: ["EAU GLACEE - Distribution"], priceKey: "same" }),
      reference("second", "Purgeur + vanne", { section: ["EAU CHAUDE - Distribution"], priceKey: "same" }),
    ]);
    expect([match.status, match.proposedReferenceId]).toEqual(["identical", "first"]);
  });

  it("asks for review when the line omits a dimension stated by the reference", () => {
    const match = matchOne(target("Tube inox 304L serti DN20", "ml"),
      [reference("r1", "DN20 - Tube inox 304L serti 22x1,2", { unit: "ml" })]);
    expect([match.status, match.proposedReferenceId]).toEqual(["to_review", "r1"]);
    expect(match.candidates[0].differences.join(" ")).toMatch(/dimension/i);
  });

  it("drops a candidate whose missing dimension pushes its word similarity below the threshold", () => {
    const match = matchOne(target("Vanne laiton levier rouge"), [
      reference("without-dn", "Vanne laiton purge bleue"),
      reference("with-dn", "Vanne laiton purge bleue DN32"),
    ]);

    expect(match).toMatchObject({
      status: "to_review",
      proposedReferenceId: "without-dn",
      candidates: [{ referenceId: "without-dn", score: 0.5, exact: false }],
    });
  });

  it("names the extra words of a similar reference article", () => {
    const match = matchOne(target("Vanne d'arrêt DN40"), [reference("r1", "Vanne d'arrêt RBS DN40")]);
    expect([match.status, match.proposedReferenceId]).toEqual(["to_review", "r1"]);
    expect(match.candidates[0].differences.join(" ")).toContain("rbs");
  });

  it("never uses an unpriced reference line", () => {
    expect(matchOne(target("Pompe de relevage"), [reference("r1", "Pompe de relevage", { priced: false })]).status).toBe("new");
  });

  it("returns at most five candidates, best first, in a stable order", () => {
    const references = ["RBS", "papillon", "bouchonnée", "boisseau", "laiton", "inox", "sphérique"]
      .map((word, index) => reference(`r${index + 1}`, `Vanne d'arrêt ${word} DN20`));
    const line = target("Vanne d'arrêt DN20");
    const first = matchOne(line, references);
    expect(first.status).toBe("to_review");
    expect(first.candidates.map((candidate) => candidate.referenceId)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
    expect(matchOne(line, [...references])).toEqual(first);
  });

  it("matches nothing for an empty designation and ignores empty reference designations", () => {
    expect(matchOne(target("   "), [reference("r1", "Vanne DN20")])).toMatchObject({ status: "new", candidates: [] });
    expect(matchOne(target("Vanne DN20"), [reference("r1", "  ")])).toMatchObject({ status: "new", candidates: [] });
  });

  it("returns one result per line in the line order", () => {
    const lines = [target("Vanne d'arrêt RBS DN32"), target("Pompe de relevage"), target("Vanne d'arrêt RBS DN40")];
    const results = matchPriceReuseLines({ targets: lines, references: [reference("r1", "Vanne d'arrêt RBS DN32")] });
    expect(results.map((result) => [result.lineId, result.status])).toEqual([
      [lines[0].id, "identical"], [lines[1].id, "new"], [lines[2].id, "new"],
    ]);
  });

  it("matches accurately via inverted word index across large single-unit reference pools", () => {
    const references: PriceReuseReferenceLine[] = [
      ...Array.from({ length: 120 }, (_, i) =>
        reference(`noise-${i}`, `Supportage console acier galva serie${i}`)
      ),
      reference("exact-pump", "Pompe de relevage condensats silencieuse"),
      reference("near-pump", "Pompe de relevage condensats"),
      reference("dn-absent", "Vanne papillon fonte manuelle"),
      reference("dn-conflict", "Vanne papillon fonte manuelle DN80"),
    ];
    const results = matchPriceReuseLines({
      targets: [
        target("Pompe de relevage condensats silencieuse"),
        target("Vanne papillon fonte manuelle DN50"),
      ],
      references,
    });
    expect(results[0]?.status).toBe("identical");
    expect(results[0]?.proposedReferenceId).toBe("exact-pump");
    expect(results[1]?.status).toBe("to_review");
    expect(results[1]?.proposedReferenceId).toBe("dn-absent");
    expect(results[1]?.candidates.map((c) => c.referenceId)).toEqual(["dn-absent"]);
  });
});
