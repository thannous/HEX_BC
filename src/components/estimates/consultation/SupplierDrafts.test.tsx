import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createBatch, manualNeed, toDraftLine, type Batch } from "@/lib/estimates/consultation/drafts";
import { readMyConsultationTemplate } from "@/lib/estimates/consultation/read";
import { SupplierDrafts } from "./SupplierDrafts";

vi.mock("@/lib/estimates/consultation/catalogue-actions", () => ({ loadBook: vi.fn() }));
vi.mock("@/lib/estimates/consultation/read", () => ({ readMyConsultationTemplate: vi.fn() }));
afterEach(cleanup);

const template = { message: "Bonjour {fournisseur},\nVoici mon besoin.\n{lignes}\nMerci !", line: "- {quantité} {désignation}" };
const need = manualNeed({ key: "coude", title: "Coude DN20", lot: "", unit: "u", quantity: 3 });
let latest: Batch;

// Like both parents: the request keeps its identity across renders, `update` does not.
function Request() {
  const [batch, setBatch] = useState(() => {
    const created = createBatch([toDraftLine(need, "3")!], ["Atelier"], "2027-01-10", "EUR", [need]);
    Object.assign(created.recipients[0], { intro: "Introduction du brouillon", closing: "Barres de 6 m" });
    return created;
  });
  useEffect(() => { latest = batch; }, [batch]);
  return <SupplierDrafts scope="s" offers={false} batch={batch} currency="EUR" editable today="2026-12-31"
    ready={async () => true} update={next => setBatch(next)} onOffer={vi.fn()} canApply={() => false} />;
}

it("garde le texte du modèle comme demande envoyée, puis rend le brouillon si l'envoi est décoché", async () => {
  const user = userEvent.setup();
  vi.mocked(readMyConsultationTemplate).mockResolvedValue(template);
  render(<Request />);
  await user.click(screen.getByRole("button", { name: "Utiliser mon modèle" }));
  await screen.findByRole("button", { name: "Revoir le brouillon" });
  const copied = screen.getByTestId("supply-consultation-preview").textContent!;
  expect(copied).toContain("Voici mon besoin.");
  const sent = screen.getByRole("checkbox", { name: /envoyé cette demande/ });
  await user.click(sent);
  const record = screen.getByText("Demande envoyée à Atelier").closest("section")!;
  expect(record.textContent).toContain(copied);
  expect(record).not.toHaveTextContent(/Réponse souhaitée|Introduction du brouillon|Barres de 6 m/);
  expect(screen.getByTestId("supply-consultation-preview").textContent).toBe(copied);
  await user.click(sent);
  expect(latest.recipients[0].message).toBeUndefined();
  expect(screen.getByLabelText("Introduction personnalisée")).toHaveValue("Introduction du brouillon");
  // Sent from the draft itself: the record is the draft.
  await user.click(screen.getByRole("button", { name: "Revoir le brouillon" }));
  await user.click(sent);
  expect(latest.recipients[0].message).toBeUndefined();
  expect(screen.getByText("Demande envoyée à Atelier").closest("section")).toHaveTextContent("Réponse souhaitée le 10/01/2027");
});

it("affiche le modèle même si l'enregistrement du brouillon se termine pendant sa lecture", async () => {
  const user = userEvent.setup();
  const reading = Promise.withResolvers<typeof template>();
  vi.mocked(readMyConsultationTemplate).mockReset().mockReturnValue(reading.promise);
  const { rerender } = render(<Request />);
  await user.click(screen.getByRole("button", { name: "Utiliser mon modèle" }));
  await vi.waitFor(() => expect(readMyConsultationTemplate).toHaveBeenCalled());
  rerender(<Request />);
  await act(async () => reading.resolve(template));
  expect(await screen.findByRole("button", { name: "Revoir le brouillon" })).toBeEnabled();
});
