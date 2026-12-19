import { describe, expect, it } from "vitest";

import { computeEstimateChecklist } from "@/lib/estimates/checklist";
import type { EstimateQualityFlagsByItemId } from "@/lib/estimate-quality";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `line-${index + 1}`, item_type: "line" }) as EstimateItem);
const SETTINGS = { margin_multiplier: 1.3, date_devis: "2026-12-09", validite_jours: 30 };

function criterion(key: string, input: Parameters<typeof computeEstimateChecklist>[0]) {
  const found = computeEstimateChecklist(input).criteria.find((entry) => entry.key === key);
  if (!found) throw new Error(`No criterion ${key}`);
  return found;
}

describe("estimate checklist", () => {
  it("says what a met criterion checks", () => {
    const input = { items: lines(3), qualityFlagsByItemId: {}, settings: SETTINGS };

    expect(computeEstimateChecklist(input).criteria.map(({ description, isComplete }) => [isComplete, description])).toEqual([
      [true, "Toutes les lignes ont un coût d’achat de fourniture."],
      [true, "Toutes les lignes ont une quantité valide."],
      [true, "Chaque ligne avec du temps MO a un rôle sélectionné."],
      [true, "Le multiplicateur de marge est renseigné."],
      [true, "La date du devis et la validité (jours) sont renseignées."],
    ]);
  });

  it("says what is missing on an unmet criterion, never the sentence of the met one", () => {
    const qualityFlagsByItemId: EstimateQualityFlagsByItemId = {
      "line-1": ["missing_price", "missing_labor_role"],
      "line-2": ["missing_price", "missing_quantity", "missing_labor_role"],
    };
    const input = { items: lines(3), qualityFlagsByItemId, settings: null };

    expect(computeEstimateChecklist(input).criteria.map(({ key, description, missingCount, totalCount }) =>
      [key, description, missingCount, totalCount])).toEqual([
      ["prices", "2 lignes sur 3 n’ont pas de coût d’achat de fourniture.", 2, 3],
      ["quantities", "1 ligne sur 3 n’a pas de quantité valide.", 1, 3],
      ["labor_roles", "2 lignes sur 3 ont du temps MO sans rôle sélectionné.", 2, 3],
      ["margin_defined", "La marge n’est pas renseignée dans le paramétrage.", 1, 1],
      ["validity_dates", "La date du devis ou la validité (jours) n’est pas renseignée.", 1, 1],
    ]);
  });

  it("writes a single line in the singular", () => {
    const input = { items: lines(4), qualityFlagsByItemId: { "line-2": ["missing_labor_role" as const] }, settings: SETTINGS };

    expect(criterion("labor_roles", input).description).toBe("1 ligne sur 4 a du temps MO sans rôle sélectionné.");
  });

  it("says an estimate without a line has nothing to check", () => {
    const input = { items: [], qualityFlagsByItemId: {}, settings: SETTINGS };

    expect(criterion("prices", input)).toMatchObject({
      isComplete: false,
      status: "blocking",
      description: "Le chiffrage ne contient aucune ligne.",
    });
  });
});
