import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { studyRows } from "@/lib/estimates/review/study";
import type { Item, Line } from "@/lib/estimates/review/lines";
import type { Result, ReviewSession } from "./useBeforeSendReview";
import { StudyWorkspace, firstView } from "./StudyWorkspace";

const compare = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/_actions/study-sales", () => ({ readStudySales: compare }));
const session: ReviewSession = { owner: { userId: "user", tenantId: "org" }, projectId: "affaire",
  versionId: "version", open: true, token: "2026-12-03T10:00:00Z" };
const item = (title: string, parent_id: string, cost: number | null) =>
  ({ id: title, title, parent_id, unit_code: "u", quantity: 2, line_nature: "supply_only",
    pricing_status: "priced", item_type: "line", product_id: title, unit_price_ht_cents: cost } as Item);
const items = [item("Robinet", "Base", null), item("Tube", "Option", 540)];
const lines = items.map(i => ({ id: i.id, name: i.title, parent: i.parent_id, section: i.parent_id, priced: true,
  unit: "u", qty: 2, pu: 1000, gross: 2000, supply: i.unit_price_ht_cents } as Line));
const model = studyRows([...items, ...["Base", "Option"].map(id => ({ id, title: id, parent_id: null, item_type: "section" } as Item))],
  lines, { currency: "EUR", staleDays: 90, today: "2026-12-03", tariffs: new Map(), references: new Map() },
  new Set(), [], new Map(), JSON.stringify);
const study = { ...model, blockers: [], canConsult: true, bookRead: true, emptyKits: [] };
const result = { report: { bilan: { numero: 4, montantHtCentimes: 4000 }, limites: [] },
  details: { study, excluded: [], unread: [] } } as unknown as Result;
const focus = vi.fn(), consult = vi.fn();
function View({ owner = session.owner }) {
  const [view, setView] = useState(firstView);
  return <StudyWorkspace {...{ view, setView, result, study, focus, consult }} session={{ ...session, owner }}
    money={n => String(n)} disabled={false} renderPoint={() => null} openPoint={vi.fn()}>
    Points de contrôle
  </StudyWorkspace>;
}
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});
const button = (name: string | RegExp) => screen.getByRole("button", { name });
it("filtre les chiffres et ouvre la consultation uniquement avec les identifiants des lignes visibles", () => {
  render(<View />);
  fireEvent.click(button(/^PU à obtenir/));
  expect(screen.queryByText("Tube")).toBeNull();
  fireEvent.click(button("Préparer la consultation"));
  expect(consult).toHaveBeenCalledWith(["Robinet"]);
  fireEvent.change(screen.getByLabelText("Périmètre"), { target: { value: "Option" } });
  expect(button(/^PU à obtenir/)).toHaveTextContent("0 absents");
  fireEvent.click(button("Signaler un prix reconstitué"));
  expect(button(/^PU à obtenir/)).toHaveTextContent("1 à remplacer");
  expect(focus).not.toHaveBeenCalled();
  cleanup();
  render(<View />);
  expect(button(/^PU à obtenir/)).toHaveTextContent("1 à remplacer");
  cleanup();
  render(<View owner={{ ...session.owner, userId: "autre" }} />);
  expect(button(/^PU à obtenir/)).toHaveTextContent("0 à remplacer");
});
it("demande explicitement les ventes acceptées et affiche zéro référence sans repli ni écriture", async () => {
  compare.mockResolvedValue({ comparable: true, partial: false, references: [] });
  render(<View />);
  fireEvent.click(button("Prix de vente"));
  expect(compare).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(button("Comparer les prix de vente")); });
  expect(compare).toHaveBeenCalledWith(expect.objectContaining({ status: "accepted", subjectId: "Robinet" }));
  expect(screen.getByText(/Aucune référence acceptée/)).toBeVisible();
  expect(screen.queryByText("Médiane")).toBeNull();
  expect(focus).not.toHaveBeenCalled();
});
it("compare les affaires acceptées et suspend les écarts si la lecture des devis seulement envoyés échoue en partie", async () => {
  const references = [{ project: "École", version: "base", number: 3, lineId: "tube", cents: 900,
    quantity: 3, occurrences: 2, date: "2025-11-20" }];
  compare.mockResolvedValueOnce({ comparable: true, partial: false, references })
    .mockResolvedValueOnce({ comparable: true, partial: true, references });
  render(<View />);
  fireEvent.change(screen.getByLabelText("Périmètre"), { target: { value: "Option" } });
  fireEvent.click(button("Prix de vente"));
  await act(async () => { fireEvent.click(button("Comparer les prix de vente")); });
  expect(screen.getByText("Référence unique")).toBeVisible();
  expect(screen.getByText(/\+100\/u/)).toBeVisible();
  expect(screen.getByRole("link", { name: /École/ })).toHaveAttribute("href", "/dashboard/estimates/base/edit?focusItemId=tube");
  fireEvent.change(screen.getByLabelText("Historique"), { target: { value: "sent" } });
  expect(screen.queryByText("Référence unique")).toBeNull();
  await act(async () => { fireEvent.click(button("Comparer les prix de vente")); });
  expect(compare).toHaveBeenLastCalledWith(expect.objectContaining({ status: "sent", subjectId: "Tube" }));
  expect(screen.getByText(/Recherche partielle/)).toBeVisible();
  expect(screen.queryByText(/Écart à la référence/)).toBeNull();
});

it("garde le bilan de remise à l’échelle du devis complet", () => {
  render(<View />);
  fireEvent.change(screen.getByLabelText("Périmètre"), { target: { value: "Base" } });
  fireEvent.click(button("Avant remise"));
  expect(screen.getByText("Avant remise · version complète")).toBeVisible();
  fireEvent.click(button("Revoir tous les contrôles"));
  expect(screen.getByText(/Points de contrôle/)).toBeVisible();
});
