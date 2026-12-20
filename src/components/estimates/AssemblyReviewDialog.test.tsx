import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAssemblyReview } from "@/lib/estimates/assembly-review";
import { assemblyReviewSchema } from "@/lib/estimates/schemas";
import { saveAssemblyReviews } from "@/lib/estimates/assemblies-client";
import { AssemblyReviewDialog } from "./AssemblyReviewDialog";

vi.mock("@/lib/estimates/assemblies-client", () => ({
  saveAssemblyReviews: vi.fn(),
  fetchEstimateAssembly: vi.fn(async () => ({ items: [] })),
}));
const rows = ["Vanne Ø 28 mm", "Tube Ø 28 mm", "Manchon Ø 22 mm"].map((name, i) => ({
  name, id: "00000000-0000-4000-8000-00000000000" + i,
  updatedAt: "2026-01-01T00:00:00Z", createdAt: "", itemCount: 1, description: null, createdBy: null,
  review: parseAssemblyReview({
    review_state: "draft", review_data: { score: 0, note: "À contrôler" },
    review_issues: i === 2 ? ["Prix manquant"] : [],
  }),
}));

describe("Contrôles des kits", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });
  it("keeps only checks already confirmed on every selected assembly", async () => {
    const user = userEvent.setup();
    const pending = rows.slice(0, 2).map((row, i) => ({
      ...row, review: { ...row.review, state: "review" as const, composition: true, time: i === 0 },
    }));
    render(<AssemblyReviewDialog rows={pending} series onSaved={vi.fn()} onClose={vi.fn()} />);
    await user.click(screen.getByLabelText(rows[0].name));
    expect(screen.getByLabelText(/Temps de pose/)).toBeChecked();
    await user.click(screen.getByLabelText(rows[1].name));
    expect(screen.getByLabelText(/Composition, quantités/)).toBeChecked();
    expect(screen.getByLabelText(/Temps de pose/)).not.toBeChecked();
    expect(screen.getByLabelText(/Prix/)).not.toBeChecked();
    expect(screen.getByRole("button", { name: /Valider .*kits/ })).toBeDisabled();
  });

  it("préserve une note de zéro, exclut les kits incomplets et réarme les contrôles après sélection", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    render(<AssemblyReviewDialog rows={rows} series onSaved={saved} onClose={vi.fn()} />);
    const validate = screen.getByRole("button", { name: /Valider .*kit/ });
    expect(screen.getByLabelText(rows[2].name)).toBeDisabled();
    await user.click(screen.getByLabelText(rows[0].name));
    const composition = screen.getByLabelText(/Composition, quantités/);
    await user.click(composition);
    await user.click(screen.getByLabelText(rows[1].name));
    expect(composition).not.toBeChecked();
    expect(validate).toBeDisabled();
    await user.click(composition);
    await user.click(screen.getByLabelText("Prix, taux horaires et K FO"));
    await user.click(screen.getByLabelText(/Temps de pose/));
    await user.click(validate);
    await waitFor(() => expect(saved).toHaveBeenCalledWith(2, true));
    const [entries, approve] = vi.mocked(saveAssemblyReviews).mock.calls[0];
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ score: 0, note: "À contrôler", updated_at: rows[0].updatedAt });
    expect(assemblyReviewSchema.safeParse({ entries, validate: approve }).success).toBe(true);
    expect(assemblyReviewSchema.safeParse({ entries: [entries[0], entries[0]], validate: true }).success).toBe(false);
  });

  it("la note seule n’autorise jamais l’utilisation en devis", async () => {
    const user = userEvent.setup();
    render(<AssemblyReviewDialog rows={[rows[0]]} series={false} onSaved={vi.fn()} onClose={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText("Note sur dix"), "10");
    expect(screen.getByRole("button", { name: "Valider le kit" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Enregistrer les contrôles" }));
    const [entries, approve] = vi.mocked(saveAssemblyReviews).mock.calls[0];
    expect(approve).toBe(false);
    expect(entries[0].score).toBe(10);
    expect(assemblyReviewSchema.safeParse({ entries, validate: true }).success).toBe(false);
  });
});
