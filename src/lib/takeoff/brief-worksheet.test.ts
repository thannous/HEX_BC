import { describe, expect, it } from "vitest";

import { remapChunkLocalPagesToAbsolute } from "@/lib/takeoff/chunking";
import { normalizeTakeoffExchange } from "@/lib/takeoff/exchange-normalization";
import { hypothesisPreselection } from "@/lib/takeoff/hypothesis";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";
import type { TakeoffExchange } from "@/lib/takeoff/types";

describe("brief worksheet", () => {
  it("retains a supported measurement and sends only the inferred quantity to hypothesis review", () => {
    const snapshot = confirmedPreparationFixture();
    const exchange: TakeoffExchange = { metadata: { level: "C", file_type: "pdf", prompt_version: "v1", schema_version: "v1" },
      warnings: [], confidence: 0.8, items: [
        { designation: "Tronçon A", unit: "m", quantity: 6, source_page: 1, evidence: "Cote 6 m", confidence: 0.95 },
        { designation: "Tronçon B", unit: "m", quantity: 6, source_page: 1, hypothesis: "Même portée que A", evidence: "Travée voisine", confidence: 0.6 },
      ] };
    snapshot.preparation.conventions.uncertainty_policy = "allow_estimates";
    const read = () => normalizeTakeoffExchange({ exchange, preparationSnapshot: snapshot, sourceFileName: "plan-fictif.pdf", parseWarnings: [] });
    const [measured, inferred] = read().itemsForInsert;
    expect(hypothesisPreselection(measured)).toBeNull();
    expect(hypothesisPreselection(inferred)?.is_excluded).toBe(true);
    expect(inferred.evidence).toContain("Même portée que A");
    snapshot.preparation.conventions.uncertainty_policy = "report_missing";
    const strict = read();
    expect(strict.itemsForInsert.map((row) => row.designation)).toEqual(["Tronçon A"]);
    expect(strict.exchange.warnings).toContainEqual(expect.objectContaining({ code: "QUANTITE_A_VERIFIER", message: expect.stringContaining("Tronçon B") }));
  });

  // Dogfood N76 (c): set aside under « Relever les quantités justifiées », an estimate lost its figure, and the estimator
  // had to read the plan again to learn what the model had put forward.
  it("keeps the figure of an estimate it does not count in the quantity to verify", () => {
    const snapshot = confirmedPreparationFixture();
    snapshot.preparation.conventions.uncertainty_policy = "report_missing";
    const longName = `Gaine fictive ${"très longue ".repeat(40)}`.trim();
    expect(longName.length).toBeLessThanOrEqual(500);
    const exchange: TakeoffExchange = { metadata: { level: "C", file_type: "pdf", prompt_version: "v1", schema_version: "v1" },
      warnings: [], confidence: 0.8, items: [
        { designation: "Gaine spiralée Ø200", unit: "m", quantity: 14.25, source_page: 2, hypothesis: "Longueur projetée à l’axe", evidence: "Tronçon rectiligne", confidence: 0.5 },
        { designation: "Cuvette WC", unit: "u", quantity: 1, hypothesis: "Symbole en partie masqué", confidence: 0.5 },
        { designation: "Réseau fictif", unit: "ml", quantity: 1234.5, source_page: 1, hypothesis: "Même tracé qu’au niveau bas", confidence: 0.4 },
        { designation: longName, unit: "m", quantity: 3, source_page: 1, hypothesis: "Portée supposée", confidence: 0.4 },
      ] };
    const { exchange: read, itemsForInsert } = normalizeTakeoffExchange({ exchange, preparationSnapshot: snapshot, sourceFileName: "plan-fictif.pdf", parseWarnings: [] });

    expect(itemsForInsert).toEqual([]);
    const messages = read.warnings.filter((entry) => entry.code === "QUANTITE_A_VERIFIER").map((entry) => entry.message);
    expect(messages.slice(0, 3)).toEqual([
      "Page 2 : Gaine spiralée Ø200 · estimation non comptée : 14,25 m · Longueur projetée à l’axe",
      "Cuvette WC · estimation non comptée : 1 u · Symbole en partie masqué",
      "Page 1 : Réseau fictif · estimation non comptée : 1 234,5 ml · Même tracé qu’au niveau bas",
    ]);
    // A long name gives way to the figure: what the model put forward always reaches the estimator.
    expect(messages[3]).toMatch(/^Page 1 : Gaine fictive très longue .*… · estimation non comptée : 3 m · Portée supposée$/u);

    // The reading names the page by its file: the figure still fits with a file name at its longest.
    const fileName = `${"Plan fictif ".repeat(21)}.pdf`.slice(-255);
    const chunk = { index: 0, startPage: 1, endPage: 2 };
    const located = remapChunkLocalPagesToAbsolute({ chunk, exchange: read,
      source: { fileName, sourceFileNamesByPage: [fileName, fileName], sourcePageNumbersByPage: [1, 2] } });
    const named = located.warnings.map((entry) => entry.message);
    expect(named).toHaveLength(4);
    for (const message of named) {
      expect(message.startsWith(`${fileName} · page `)).toBe(true);
      expect(message).toMatch(/ · estimation non comptée : [0-9 ,]+ (m|ml|u) · /u);
    }
  });
});
