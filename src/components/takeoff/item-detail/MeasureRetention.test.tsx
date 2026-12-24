import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MeasureRetention, type MeasureRetentionControl } from "@/components/takeoff/item-detail/MeasureRetention";
import type { MeasureReview } from "@/lib/takeoff/measure-review-contracts";

// TI-749: the retention shows the confidence of each contribution as a level, with its failed controls as reasons,
// and the proof threshold without a number. Ways it fails: « Confiance · 17 % » and « seuil de 50 % ».

const contribution = (observation: string, confidence: number, failures: string[]): MeasureReview["rows"][number] => ({
  id: null, observation_id: observation, failures, justification: [], page: 2, evidence: "Repère fictif", quantity: 3, unit: "u",
  confidence, author: null, needs_justification: false, low_confidence: confidence < 0.5,
});

const REVIEW: MeasureReview = {
  answer_id: "66666666-6666-4666-8666-666666666661", item_id: "66666666-6666-4666-8666-666666666662",
  plan_id: "66666666-6666-4666-8666-666666666663", revision: "b".repeat(64), decision_revision: 0, quantity: 6, unit: "u",
  expected_unit: "u", reference: 6, gap: null, gap_required: false, previously_retained: false, effective_decision: null,
  retained: null, reason: null, confidence_threshold: 0.5, rules_required: true, proof_required: true,
  rows: [
    contribution("66666666-6666-4666-8666-666666666664", 0.17, []),
    contribution("66666666-6666-4666-8666-666666666665", 0.9, ["Échelle non contrôlée sur la page."]),
  ],
};

afterEach(() => cleanup());

describe("MeasureRetention confidence", () => {
  it("ouvre uniquement la mesure et la révision proposées sans attester aucun contrôle", () => {
    const control = createRef<MeasureRetentionControl>();
    const renderFor = (canReview: boolean) => <MeasureRetention control={control} projectId="p" jobId="j"
      label="Conduite" planName="plan.pdf" review={{ ...REVIEW, gap_required: true }} canReview={canReview}
      onRefresh={vi.fn()} onRefused={() => false} />;
    const { rerender } = render(renderFor(false));
    const prepare = () => control.current!.prepare(REVIEW.answer_id, REVIEW.revision);
    expect(prepare()).toBe(false);
    rerender(renderFor(true));
    expect(control.current!.prepare("other", REVIEW.revision)).toBe(false);
    expect(control.current!.prepare(REVIEW.answer_id, "stale")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => { expect(prepare()).toBe(true); });
    expect(prepare()).toBe(false);
    const dialog = within(screen.getByRole("dialog", { name: "Retenir cette mesure" }));
    expect(dialog.getAllByRole("checkbox")).toHaveLength(3);
    for (const check of dialog.getAllByRole("checkbox")) expect(check).not.toBeChecked();
    expect(dialog.getByRole("button", { name: "Retenir cette mesure" })).toBeDisabled();
  });

  it("shows each contribution's level and the proof threshold without a share", () => {
    render(<MeasureRetention projectId="66666666-6666-4666-8666-666666666666" jobId="66666666-6666-4666-8666-666666666667"
      label="Compteur fictif" planName="plan-fictif.pdf" review={REVIEW} canReview canValidate onRefresh={vi.fn()} onRefused={() => false} />);
    expect(screen.getByText(/Vous validez la quantité à l’étape suivante/)).toHaveTextContent("L’envoi au devis reste séparé");
    fireEvent.click(screen.getByRole("button", { name: "Retenir cette mesure" }));
    const dialog = screen.getByRole("dialog", { name: "Retenir cette mesure" });
    expect(within(dialog).getAllByText(/^Confiance · /).map((entry) => entry.textContent)).toEqual(["Confiance · faible", "Confiance · moyenne"]);
    expect(within(dialog).getByText("Contrôle en échec · Échelle non contrôlée sur la page.")).toBeVisible();
    expect(within(dialog).getByText("Confiance sous le seuil qui demande de vérifier la preuve.")).toBeVisible();
    expect(dialog.textContent).not.toMatch(/%/);
  });
});

// N60: the dialog said « Écart à la DPGF · 3 u » where the poste says « 3 u de plus · +300 % »: one gap, one wording.
describe("MeasureRetention gap", () => {
  it("says the gap to the DPGF with its direction and share, as the poste does", () => {
    const review: MeasureReview = { ...REVIEW, quantity: 4, reference: 1, gap: 3, gap_required: true, rules_required: false,
      proof_required: false, rows: [] };
    render(<MeasureRetention projectId="66666666-6666-4666-8666-666666666666" jobId="66666666-6666-4666-8666-666666666667"
      label="Compteur fictif" planName="plan-fictif.pdf" review={review} canReview onRefresh={vi.fn()} onRefused={() => false} />);
    fireEvent.click(screen.getByRole("button", { name: "Retenir cette mesure" }));
    const dialog = screen.getByRole("dialog", { name: "Retenir cette mesure" });
    expect(within(dialog).getByText("Écart à la DPGF · 3 u de plus · +300 %")).toBeVisible();
    expect(within(dialog).getByRole("checkbox", { name: "J’ai vérifié l’écart à la DPGF." })).not.toBeChecked();
  });

  it("says a count under the DPGF as a shortfall", () => {
    const review: MeasureReview = { ...REVIEW, quantity: 4, reference: 8, gap: 4, gap_required: true, rules_required: false,
      proof_required: false, rows: [] };
    render(<MeasureRetention projectId="66666666-6666-4666-8666-666666666666" jobId="66666666-6666-4666-8666-666666666667"
      label="Compteur fictif" planName="plan-fictif.pdf" review={review} canReview onRefresh={vi.fn()} onRefused={() => false} />);
    fireEvent.click(screen.getByRole("button", { name: "Retenir cette mesure" }));
    expect(within(screen.getByRole("dialog")).getByText("Écart à la DPGF · 4 u de moins · -50 %")).toBeVisible();
  });
});
