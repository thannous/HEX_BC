import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ConfidenceHeader } from "@/components/takeoff/ConfidenceHeader";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";

// TI-749: the header counts each line at the level lineConfidence gives it, doubts included. Ways it fails: it counts
// on the score and the failed rules only, so a vector line read before the rule (0.9) is counted « Élevée ».

const line = (id: string, confidence: number, metadata: Record<string, unknown>): ReviewItem => ({
  id, designation: `Ligne fictive ${id}`, quantity: 12, unit: "ml", confidence, evidence: null, source_file_name: "plan-fictif.pdf",
  source_page: 1, metadata, is_excluded: false, exclusion_reason: null, is_verified: false, verified_at: null, verified_by: null,
  created_at: "2026-11-30T10:00:00.000Z", updated_at: "2026-11-30T10:00:00.000Z", _dirty: false, _saving: false, _error: null,
});

afterEach(() => cleanup());

describe("ConfidenceHeader", () => {
  it("counts awaiting measurements and leaves human additions out of model confidence", () => {
    const pending = { ...line("x", 0.8, { arrival_review: { category: "count", reason: "À vérifier" } }),
      is_excluded: true, exclusion_reason: "À vérifier" };
    render(<ConfidenceHeader items={[pending, line("y", 0.1, { outline_answer: "a" })]} />);
    expect(screen.getByRole("heading", { name: "Confiance de la lecture" })).toBeVisible();
    expect(screen.getAllByText("1 ligne")).toHaveLength(1);
    expect(screen.getByText("1 ouvrage ajouté en revue, sans niveau de confiance.")).toBeVisible();
  });

  it("says nothing when every line has the same level, which each line already says", () => {
    render(<ConfidenceHeader items={[line("a", 0.9, {}), line("b", 0.95, {})]} />);
    expect(screen.queryByRole("heading", { name: "Confiance de la lecture" })).toBeNull();
  });

  it("counts a vector line read before the rule, or with a retained doubt, at medium", () => {
    const vector = { group_id: "g-1" };
    render(<ConfidenceHeader items={[
      line("a", 0.9, { vector }),
      line("b", 0.5, { vector, confidence: { rule_version: 1, doubts: ["DN_NOT_READ"] } }),
      line("c", 0.9, { vector, confidence: { rule_version: 1, doubts: [] } }),
    ]} />);
    const region = screen.getByRole("region", { name: "Confiance de la lecture" });
    const count = (level: string) => within(region).getByText(level).nextElementSibling;
    expect(count("Élevée")).toHaveTextContent("1 ligne");
    expect(count("Moyenne")).toHaveTextContent("2 lignes");
    // A level no line has is not shown, nor a level of the whole takeoff, which could contradict its lines.
    expect(within(region).queryByText("Faible")).toBeNull();
    expect(region).not.toHaveTextContent("globale");
    expect(region.textContent).not.toMatch(/\d\s*%/);
  });
});
