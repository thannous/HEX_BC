import { describe, expect, it } from "vitest";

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
});
