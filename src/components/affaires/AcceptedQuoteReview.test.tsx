import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AcceptedQuoteReview } from "./AcceptedQuoteReview";
import { confirmQuoteAction } from "@/app/dashboard/affaires/_actions/accepted-quote";

vi.mock("@/app/dashboard/affaires/_actions/accepted-quote", () => ({ confirmQuoteAction: vi.fn(async () => ({ error: null })) }));
vi.mock("@/components/products/costing-workbook/LeaveImportGuard", () => ({ LeaveImportGuard: () => null }));
vi.mock("./IntakePdfPreview", () => ({ IntakePdfPreview: () => null }));

it("preserves hand edits, reopens an undone attachment and gates an otherwise balanced sale", async () => {
  render(<AcceptedQuoteReview projectId="p" documentId="d" review={{
    rows: [{ source:"P. 1 · ligne 2", title:"Tube", quantity:"2", unit:"m", price:"10" }],
    mentions: [{ source:"P. 1 · ligne 3", text:"Raccords exclus" }], scope:"PDF", unimported:[], totals:{}, notes:[],
    fileName:"devis.pdf", sha256:"a".repeat(64), updatedAt:"date",
  }} />);
  const title = screen.getByLabelText("Poste 1");
  fireEvent.change(title, {target:{value:"Tube PER"}});
  fireEvent.change(screen.getByLabelText("Montant HT vendu"), {target:{value:"20"}});
  expect(screen.getByText("Montants concordants")).toBeVisible();
  const confirm = screen.getByRole("checkbox");
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Rapprocher/), {target:{value:"0"}});
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  fireEvent.click(screen.getByRole("button",{name:"Annuler le choix"}));
  expect(confirm).toBeDisabled();
  expect(confirm).not.toBeChecked();
  expect(title).toHaveValue("Tube PER");
  fireEvent.change(screen.getByLabelText(/Rapprocher/), {target:{value:"0"}});
  fireEvent.click(confirm);
  fireEvent.click(screen.getByRole("button",{name:"Figer la référence"}));
  await waitFor(() => expect(confirmQuoteAction).toHaveBeenCalledWith("p","d", expect.objectContaining({
    lines:[expect.objectContaining({title:"Tube PER Raccords exclus"})], decisions:[{source:"P. 1 · ligne 3",target:0}],
  })));
});

it("réouvre la décision à la restauration d'une option précédemment écartée", () => {
  render(<AcceptedQuoteReview projectId="p" documentId="d" review={{
    rows: [{ source:"P. 1 · ligne 2", title:"Tube", quantity:"2", unit:"m", price:"10" },
      {source:"P. 1 · ligne 3",title:"Option A",quantity:"0",price:"5",unit:"u",unquantified:true}],
    mentions: [{source:"P. 1 · ligne 3", text:"Option A", attachedTo:"P. 1 · ligne 3", option:true}], scope:"PDF", unimported:[], totals:{}, notes:[],
    fileName:"devis.pdf", sha256:"a".repeat(64), updatedAt:"date",
  }} />);
  fireEvent.change(screen.getByLabelText("Montant HT vendu"), {target:{value:"20"}});
  fireEvent.click(screen.getByRole("button", {name:/Écarter les 1/}));
  fireEvent.change(screen.getByLabelText(/Rapprocher/), {target:{value:"exclude"}});
  const confirm = screen.getByRole("checkbox");
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Motif pour/),{target:{value:"Option écartée"}});
  expect(confirm).toBeEnabled();
  fireEvent.click(screen.getByRole("button", {name:/Rétablir les/}));
  expect(confirm).toBeDisabled();
  expect(screen.queryByLabelText(/Motif pour/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Quantité 2"),{target:{value:"1"}});
  fireEvent.change(screen.getByLabelText("Montant HT vendu"),{target:{value:"25"}});
  expect(confirm).toBeEnabled();
});

it("ouvre les sources sans confirmer la référence et permet de corriger les montants proposés", () => {
  render(<AcceptedQuoteReview projectId="p" documentId="d" review={{
    rows: [{ source: "P. 1 · ligne 2", title: "Tube", quantity: "2", unit: "m", price: "10" }],
    scope: "PDF", fileName: "devis.pdf", sha256: "a".repeat(64), updatedAt: "date",
    unimported: [{ source: "P. 2 · ligne 2", text: "Forfait indicatif", reason: "Colonnes de chiffrage non reconnues" }],
    totals: { sold: { cents: 1800, source: "P. 3 · ligne 2" }, discount: { cents: 200, source: "P. 3 · ligne 1" } },
    notes: [{ code: "HL", text: "Attentes existantes", source: "P. 4 · ligne 2", section: { title: "Plomberie", source: "P. 4 · ligne 1" } }],
  }} />);
  fireEvent.click(screen.getByRole("button", { name: "1 ligne importée" }));
  expect(screen.getByText("Tube")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "1 ligne non importée" }));
  expect(screen.getByText("Forfait indicatif")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "P. 2 · ligne 2" }));
  expect(screen.getByRole("dialog", { name: "devis.pdf" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
  const sold = screen.getByLabelText("Montant HT vendu");
  expect(sold).toHaveValue("18,00");
  expect(screen.getByLabelText("Remise globale HT")).toHaveValue("2,00");
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: /Notes de périmètre/ }));
  expect(screen.getByRole("heading", { name: "Plomberie" })).toBeVisible();
  expect(screen.getByText(/Attentes existantes/)).toBeVisible();
  expect(screen.getByRole("checkbox")).toBeEnabled();
  fireEvent.change(sold, { target: { value: "19" } });
  expect(screen.getByRole("checkbox")).toBeDisabled();
});
