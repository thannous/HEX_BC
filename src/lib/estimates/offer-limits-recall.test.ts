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

  it("matches whole words only, outside the rubric subtitles", () => {
    // « Dépose » does not cite « Pose » ; « Pose » alone, or followed by punctuation, does.
    expect(isRecalledInLimits("Non compris\n- Dépose des appareils", "Pose")).toBe(false);
    expect(isRecalledInLimits("Non compris\n- Pose, raccordement", "Pose")).toBe(true);
    // The « Non compris » subtitle does not cite a line titled « Compris » ; the same words in a bullet do.
    expect(isRecalledInLimits("Conditions\nNon compris :\n- Fosse", "Compris")).toBe(false);
    expect(isRecalledInLimits("Non compris\n- Non compris dans le lot", "Compris")).toBe(true);
  });

  it("never joins words across a rubric subtitle and ignores what the « Compris » rubric lists", () => {
    expect(isRecalledInLimits("Conditions\nCalorifuge\nCompris\nréseau ECS", "Calorifuge réseau ECS")).toBe(false);
    expect(isRecalledInLimits("Compris\n- Calorifuge réseau ECS", "Calorifuge réseau ECS")).toBe(false);
    expect(isRecalledInLimits("Compris\n- Essais\nNon compris\n- Calorifuge\n  réseau ECS", "Calorifuge réseau ECS")).toBe(true);
    expect(isRecalledInLimits("Calorifuge réseau ECS à la charge du client.", "Calorifuge réseau ECS")).toBe(true);
  });

  const line = (title: string, statusLabel = "Hors lot"): ExclusionRecallLine => ({ id: title, title, statusLabel });

  it("opens « Non compris » at the end of the text, or starts the text with it", () => {
    expect(planExclusionRecall("Prix ferme.\n\n", [line("Fosse"), line("Dallage", "Pour mémoire")]))
      .toEqual({ text: "Prix ferme.\n\nNon compris\n- Fosse (Hors lot)\n- Dallage (Pour mémoire)\n\n", missing: [line("Fosse"), line("Dallage", "Pour mémoire")], overflow: 0 });
    expect(planExclusionRecall("", [line("Fosse")]).text).toBe("Non compris\n- Fosse (Hors lot)");
  });

  it("adds the missing bullets at the end of the « Non compris » rubric, before the next one, and skips those already written", () => {
    const text = "Conditions\n- Prix ferme\nNon compris :\n- Compte prorata\n- Fosse (Hors lot)\n\nCompris\n- Essais";
    expect(planExclusionRecall(text, [line("Fosse"), line("Dallage")]).text)
      .toBe("Conditions\n- Prix ferme\nNon compris :\n- Compte prorata\n- Fosse (Hors lot)\n- Dallage (Hors lot)\n\nCompris\n- Essais");
    const done = planExclusionRecall(text, [line("Fosse")]);
    expect(done).toEqual({ text, missing: [], overflow: 0 });
  });

  it("keeps the original text around the insertion: its line breaks and its trailing blank lines", () => {
    expect(planExclusionRecall("Non compris\r\n- Prorata\r\n\r\nCompris\r\n- Essais\r\n\r\n", [line("Fosse")]).text)
      .toBe("Non compris\r\n- Prorata\r\n- Fosse (Hors lot)\r\n\r\nCompris\r\n- Essais\r\n\r\n");
    expect(planExclusionRecall("Prix ferme.\r\n", [line("Fosse")]).text).toBe("Prix ferme.\r\n\r\nNon compris\r\n- Fosse (Hors lot)\r\n");
  });

  it("writes one bullet for lines with the same title and status, untitled lines included", () => {
    const plan = planExclusionRecall("", [line("Fosse"), line(" FOSSE "), line("Fosse", "Pour mémoire"), line("Sans titre"), line("Sans titre")]);
    expect(plan.text).toBe("Non compris\n- Fosse (Hors lot)\n- Fosse (Pour mémoire)\n- Sans titre (Hors lot)");
    expect(plan.missing.map((entry) => entry.title)).toEqual(["Fosse", "Fosse", "Sans titre"]);
  });

  it("inserts nothing when the recall does not fit in the limits, and says by how much", () => {
    const full = "x".repeat(OFFER_LIMITS_MAX_LENGTH - 10);
    const plan = planExclusionRecall(full, [line("Réseaux sous dallage")]);
    expect(plan.text).toBe(full);
    expect(plan.overflow).toBe(`\n\nNon compris\n- Réseaux sous dallage (Hors lot)`.length - 10);
  });
});
