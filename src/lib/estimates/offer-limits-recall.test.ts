import { describe, expect, it } from "vitest";

import {
  isRecalledInLimits, listExclusionRecallLines, planExclusionRecall, type ExclusionRecallLine,
} from "@/lib/estimates/offer-limits-recall";
import { OFFER_LIMITS_MAX_LENGTH } from "@/lib/estimates/provisional-quantity";

const reserve = { kind: "reserve", basis: "private_estimate", code: "pending_survey", note: null,
  decided_by: "11111111-1111-4111-8111-111111111111", decided_at: "2026-12-10T10:00:00.000Z" };

describe("offer limits recall", () => {
  it("lists the « Pour mémoire » and « Hors lot » lines and the reserved « Non chiffrée » ones, with their printed status", () => {
    const lines = listExclusionRecallLines([
      { id: "s", item_type: "section", title: "Lot", pricing_status: null },
      { id: "p", item_type: "line", title: "Tube", pricing_status: "priced" },
      { id: "m", item_type: "line", title: " Réseaux sous dallage ", pricing_status: "for_memory" },
      { id: "h", item_type: "line", title: "Fosse existante", pricing_status: "out_of_scope" },
      { id: "i", item_type: "line", title: "Essais", pricing_status: "included" },
      { id: "a", item_type: "line", title: "Sans objet", pricing_status: "not_applicable" },
      { id: "n", item_type: "line", title: "À classer", pricing_status: "not_priced" },
      { id: "r", item_type: "line", title: "Relevé", pricing_status: "not_priced", offer_choice: reserve },
    ]);
    expect(lines.map(({ id, title, statusLabel }) => [id, title, statusLabel])).toEqual([
      ["m", "Réseaux sous dallage", "Pour mémoire"], ["h", "Fosse existante", "Hors lot"], ["r", "Relevé", "Non chiffrée"],
    ]);
  });

  it("finds a title anywhere in the limits, whatever its case and blanks", () => {
    expect(isRecalledInLimits("Non compris\n- RÉSEAUX   sous\ndallage (Hors lot)", "Réseaux sous dallage")).toBe(true);
    expect(isRecalledInLimits("Non compris", "Réseaux")).toBe(false);
    expect(isRecalledInLimits(null, "Réseaux")).toBe(false);
  });

  const line = (title: string, statusLabel = "Hors lot"): ExclusionRecallLine => ({ id: title, title, statusLabel });

  it("opens « Non compris » at the end of the text, or starts the text with it", () => {
    expect(planExclusionRecall("Prix ferme.\n\n", [line("Fosse"), line("Dallage", "Pour mémoire")]))
      .toEqual({ text: "Prix ferme.\n\nNon compris\n- Fosse (Hors lot)\n- Dallage (Pour mémoire)", missing: [line("Fosse"), line("Dallage", "Pour mémoire")], overflow: 0 });
    expect(planExclusionRecall("", [line("Fosse")]).text).toBe("Non compris\n- Fosse (Hors lot)");
  });

  it("adds the missing bullets at the end of the « Non compris » rubric, before the next one, and skips those already written", () => {
    const text = "Conditions\n- Prix ferme\nNon compris :\n- Compte prorata\n- Fosse (Hors lot)\n\nCompris\n- Essais";
    expect(planExclusionRecall(text, [line("Fosse"), line("Dallage")]).text)
      .toBe("Conditions\n- Prix ferme\nNon compris :\n- Compte prorata\n- Fosse (Hors lot)\n- Dallage (Hors lot)\n\nCompris\n- Essais");
    const done = planExclusionRecall(text, [line("Fosse")]);
    expect(done).toEqual({ text, missing: [], overflow: 0 });
  });

  it("inserts nothing when the recall does not fit in the limits, and says by how much", () => {
    const full = "x".repeat(OFFER_LIMITS_MAX_LENGTH - 10);
    const plan = planExclusionRecall(full, [line("Réseaux sous dallage")]);
    expect(plan.text).toBe(full);
    expect(plan.overflow).toBe(`\n\nNon compris\n- Réseaux sous dallage (Hors lot)`.length - 10);
  });
});
