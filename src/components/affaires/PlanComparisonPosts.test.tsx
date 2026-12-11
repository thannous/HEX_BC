import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ComparisonProof, ComparisonRow } from "@/lib/affaires/plan-set-comparison";
import { PlanComparisonPosts } from "./PlanComparisonPosts";

const original: ComparisonProof = {
  before: { fileId: "ref", page: 1 }, after: { fileId: "rev", page: 1 },
  anchors: [{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.2 }, { x: 0.2, y: 0.3 }, { x: 0.9, y: 0.3 }],
};
const pageTwo: ComparisonProof = { ...original, after: { fileId: "annexe", page: 2 } };
const historical: ComparisonRow = {
  kind: "new", id: "added", title: "Vanne", unit: "u", quantity: 3, decision: "retained", proof: original,
};

function setup(proof: ComparisonProof | null, rows: ComparisonRow[] = []) {
  const props = {
    rows, lines: [{ id: "line", title: "Tuyau", unit: "m", priceCents: 500, quantity: 15 }],
    files: [["ref", "Plan A"], ["rev", "Plan B"], ["annexe", "Annexe"]].map(([id, name]) =>
      ({ id, name, setId: id, hash: null, pages: 2 })),
    currency: "EUR" as const, readOnly: false, canExport: false,
    exportContext: { estimate: "Devis", reference: "A", revised: "B", partial: false, unmatched: 0 },
    onRow: vi.fn(), onProof: vi.fn(), onFormDirty: vi.fn(),
  };
  const view = render(<PlanComparisonPosts {...props} proof={proof} />);
  return { ...props, display: (next: ComparisonProof | null, currentRows = rows) =>
    view.rerender(<PlanComparisonPosts {...props} proof={next} rows={currentRows} />) };
}

const button = (name: string) => screen.getByRole("button", { name });
const quantity = () => screen.getByLabelText(/Quantité révisée/);
const adopt = "Utiliser la preuve affichée";

function openLine() {
  fireEvent.click(button("Relever un écart"));
  fireEvent.change(screen.getByLabelText("Poste à examiner"), { target: { value: "line" } });
  fireEvent.change(quantity(), { target: { value: "2,5" } });
}

describe("preuve du poste en cours de saisie", () => {
  it("conserve la quantité en changeant de page et attend un rattachement explicite", () => {
    const form = setup(original);
    openLine();
    expect(form.onFormDirty).toHaveBeenLastCalledWith(true);
    form.display(null);
    expect(button("Ajouter au tableau")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Confirmez les pages et leur calage");
    expect(screen.queryByRole("button", { name: adopt })).toBeNull();
    fireEvent.submit(screen.getByRole("form"));
    expect(form.onRow).not.toHaveBeenCalled();

    form.display(pageTwo);
    expect(screen.getByRole("status")).toHaveTextContent("Annexe · p. 2");
    expect(screen.getByText(/^Preuve de la saisie/)).toHaveTextContent("Plan B · p. 1");
    fireEvent.submit(screen.getByRole("form"));
    expect(form.onRow).not.toHaveBeenCalled();
    expect(quantity()).toHaveValue("2,5");
    fireEvent.click(button(adopt));
    expect(quantity()).toHaveFocus();
    fireEvent.click(button("Ajouter au tableau"));
    expect(form.onRow).toHaveBeenCalledWith({ id: "line", kind: "existing", quantity: 2.5, proof: pageTwo, decision: "pending" });
    expect(form.onFormDirty).toHaveBeenLastCalledWith(false);
  });

  it.each([0, 1, 2, 3])("détecte une coordonnée modifiée au repère %i sur la même paire", index => {
    const form = setup(original);
    openLine();
    form.display(structuredClone(original));
    expect(button("Ajouter au tableau")).toBeEnabled();
    const adjusted = structuredClone(original);
    adjusted.anchors![index].y += 0.01;
    form.display(adjusted);
    expect(button("Ajouter au tableau")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Les repères de calage des mêmes pages ont changé.");
    fireEvent.click(button(adopt));
    fireEvent.click(button("Ajouter au tableau"));
    expect(form.onRow).toHaveBeenCalledWith(expect.objectContaining({ proof: adjusted, quantity: 2.5 }));
  });

  it("conserve la source et la décision d’un poste historique rouvert après rechargement", () => {
    const form = setup(null, [historical]);
    fireEvent.click(button("Modifier le poste · Vanne"));
    expect(form.onProof).toHaveBeenCalledWith(original);
    form.display(structuredClone(original));
    expect(quantity()).toHaveValue("3");
    fireEvent.click(button("Mettre à jour le poste"));
    expect(form.onRow).toHaveBeenCalledWith(historical);
  });

  it("remet en vérification un poste retenu si seul son calage est remplacé", () => {
    const form = setup(pageTwo, [historical]);
    fireEvent.click(button("Modifier le poste · Vanne"));
    form.display(original);
    const corrected = { ...original, anchors: null };
    form.display(corrected);
    expect(button("Mettre à jour le poste")).toBeDisabled();
    fireEvent.click(button(adopt));
    expect(screen.getByLabelText("Libellé")).toHaveValue("Vanne");
    fireEvent.click(button("Mettre à jour le poste"));
    expect(form.onRow).toHaveBeenCalledWith({ ...historical, proof: corrected, decision: "pending" });
  });

  it("préserve une décision modifiée dans le tableau pendant l’édition de la ligne", () => {
    const form = setup(original, [historical]);
    fireEvent.click(button("Modifier le poste · Vanne"));
    fireEvent.change(screen.getByLabelText("Décision · Vanne"), { target: { value: "excluded" } });
    const current = { ...historical, decision: "excluded" as const };
    expect(form.onRow).toHaveBeenLastCalledWith(current);
    form.display(original, [current]);
    fireEvent.click(button("Mettre à jour le poste"));
    expect(form.onRow).toHaveBeenLastCalledWith(current);
  });

  it("refuse une feuille révisée seule pour un poste du devis et permet d’annuler", () => {
    const form = setup(original);
    openLine();
    form.display({ before: null, after: original.after, anchors: null });
    expect(button("Ajouter au tableau")).toBeDisabled();
    expect(screen.queryByRole("button", { name: adopt })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("confirmez aussi une page de référence");
    fireEvent.submit(screen.getByRole("form"));
    expect(form.onRow).not.toHaveBeenCalled();
    fireEvent.click(button("Annuler"));
    expect(form.onFormDirty).toHaveBeenLastCalledWith(false);
  });
});
