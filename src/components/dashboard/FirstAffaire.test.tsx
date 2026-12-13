import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES, affaireSelectionError } from "@/lib/affaires/intake";
import { FirstAffaire } from "./FirstAffaire";

vi.mock("@/components/affaires/AffaireOnboardingClient", () => ({
  AffaireOnboardingClient: ({ files, onCancel }: { files: File[]; onCancel: () => void }) =>
    <button onClick={onCancel}>{files.map(file => file.name).join(", ")}</button>,
}));

describe("première affaire", () => {
  it("retains the selected files when creation refreshes the empty dashboard before the upload ends", async () => {
    const page = (empty: boolean) => <FirstAffaire empty={empty} engineer>Affaires en cours</FirstAffaire>;
    const { rerender } = render(page(true));
    fireEvent.drop(screen.getByRole("heading", { name: "Préparer votre première affaire" }), {
      dataTransfer: { files: [new File(["a"], "Plan.pdf"), new File(["b"], "DPGF.XLSX")] },
    });
    const cancel = await screen.findByRole("button", { name: "Plan.pdf, DPGF.XLSX" });
    rerender(page(false));
    expect(cancel).toBeVisible();
    expect(screen.queryByText("Affaires en cours")).toBeNull();
    fireEvent.click(cancel);
    expect(screen.getByText("Affaires en cours")).toBeVisible();
  });

  it("explains the first invalid selection before an affaire can be created", () => {
    expect(affaireSelectionError([{ name: "dce.zip", size: 1 }])).toContain("Dossier ou ZIP");
    expect(affaireSelectionError([{ name: "Vide.xls", size: 0 }])).toContain("est vide");
    expect(affaireSelectionError([{ name: "Plan.pdf", size: AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES + 1 }])).toContain("50 Mo");
  });
});
