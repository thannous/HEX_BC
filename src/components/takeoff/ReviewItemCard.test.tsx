import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReviewItemCard } from "@/components/takeoff/ReviewItemCard";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";

// TI-749: the card shows the line's confidence as a level with its reasons, from lineConfidence. Ways it fails: a bar
// as wide as the score and a « 50 % » badge; the level ignores the doubts of a vector reading; the reasons are not shown.

const line = (confidence: number | null, metadata: Record<string, unknown>): ReviewItem => ({
  id: "55555555-5555-4555-8555-555555555555", designation: "Réseau EF fictif", quantity: 18, unit: "ml", confidence,
  evidence: null, source_file_name: "plan-fictif.pdf", source_page: 2, metadata, is_excluded: false, exclusion_reason: null,
  is_verified: false, verified_at: null, verified_by: null, created_at: "2026-11-30T10:00:00.000Z",
  updated_at: "2026-11-30T10:00:00.000Z", _dirty: false, _saving: false, _error: null,
});

function renderCard(item: ReviewItem) {
  render(<ReviewItemCard item={item} isReviewed={false} isAccepted={false} onAccept={vi.fn()} onReject={vi.fn()} />);
  return screen.getByRole("article", { name: item.designation });
}

afterEach(() => cleanup());

describe("ReviewItemCard confidence", () => {
  it("shows the level of a vector line with its retained doubt, and no share", () => {
    const card = renderCard(line(0.5, { vector: { group_id: "g-1" }, confidence: { rule_version: 1, doubts: ["MATERIAL_NOT_READ", "DASHED_STROKE"] } }));
    expect(within(card).getByText("Moyenne")).toBeVisible();
    const reasons = within(card).getByRole("list", { name: "Raisons du niveau de confiance" });
    expect(within(reasons).getAllByRole("listitem").map((entry) => entry.textContent)).toEqual(["Matériau non lu sur le plan."]);
    expect(card.textContent).not.toMatch(/%/);
    expect(card.querySelector("[style*='width']")).toBeNull();
  });

  it("shows a line at 0.9 without any reason at high, with no list of reasons", () => {
    const card = renderCard(line(0.9, { category: "réseau" }));
    expect(within(card).getByText("Élevée")).toBeVisible();
    expect(within(card).queryByRole("list", { name: "Raisons du niveau de confiance" })).toBeNull();
    expect(card.textContent).not.toMatch(/%/);
  });
});
