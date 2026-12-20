import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AssemblyEditorDialog } from "./AssemblyEditorDialog";

const tube = {
  id: "12121212-1212-4121-8121-121212121212", designation: "Tube de démonstration", reference: "TUB-20",
  material: "Inox", dimensions: "DN 20", unit: "ml", unit_price_cents: 500, is_active: true,
  labor_hours_per_unit: 0.1, default_k_fo: 1.1, default_k_mo: null, labor_role_id: null,
};
const elbow = {
  ...tube, id: "23232323-2323-4232-8232-232323232323", designation: "Coude de démonstration",
  reference: "COU-20", unit: "u", unit_price_cents: 0,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openKit({ canEdit = true, unit = "ml", reject = false } = {}) {
  const user = userEvent.setup();
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  const writes: unknown[] = [];
  let catalogue = { ...tube, unit };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const ok = (data: unknown) => Response.json({ ok: true, data });
    if (url.endsWith("/packagings")) return ok({
      can_edit: canEdit, items: [{ id: "bar", label: "Barre", quantity: 6, unit: "ml", is_usual: true }],
    });
    if (url === "/api/products") {
      const payload = JSON.parse(String(init?.body));
      writes.push(payload);
      if (reject) return Response.json({ error: { message: "Modification refusée" } }, { status: 403 });
      catalogue = { ...catalogue, ...payload.item };
      return ok({ item: catalogue });
    }
    return ok({ items: [catalogue, elbow] });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<AssemblyEditorDialog initialArticles={[tube, elbow]} laborRoles={[]} supplyTypes={[]}
    isSubmitting={false} onClose={onClose} onSubmit={onSubmit} />);
  const button = (name: string) => screen.getByRole("button", { name });
  const click = (name: string) => user.click(button(name));
  const tab = (name: string) => user.click(screen.getByRole("tab", { name }));
  const panel = (name: string) => screen.getByRole("tabpanel", { name });
  return { user, button, click, tab, panel, onSubmit, onClose, writes };
}

it("switches tabs, keeps the tab on the next article and returns to the unsaved kit", async () => {
  const { user, click, tab, panel, onSubmit, onClose } = openKit();
  const qty = screen.getAllByLabelText("Quantité par défaut")[0];
  await user.type(screen.getByLabelText("Unité de l'ouvrage"), "ml");
  await user.clear(qty);
  await user.type(qty, "2");
  await click(tube.designation);
  expect(await screen.findByText("Barre de 6 ml")).toBeVisible();
  expect(panel("Fiche")).toHaveTextContent("2 ml");
  await tab("Coût");
  await click("100 ml");
  expect(panel("Coût")).toHaveTextContent("200 ml");
  await click("Article suivant");
  expect(panel("Coût")).toHaveTextContent("Prix de référence manquant");
  expect(await screen.findByRole("heading", { name: elbow.designation })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Article du kit" })).toBeNull());
  expect(qty).toHaveValue(2);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("can take just the catalogue time without replacing the kit's fixed K FO", async () => {
  const { user, click, tab, panel, writes } = openKit();
  const factor = screen.getAllByLabelText("Coefficient FO")[0];
  const hours = screen.getAllByLabelText("Temps MO (h)")[0];
  await user.clear(factor);
  await user.type(factor, "1.3");
  await user.clear(hours);
  await user.type(hours, "0.5");
  await click(tube.designation);
  await tab("Écarts");
  const comparison = within(panel("Écarts"));
  await user.click(comparison.getByRole("checkbox", { name: "Reprendre K FO" }));
  expect(comparison.getByRole("checkbox", { name: "Reprendre Pose" })).toBeChecked();
  await tab("Coût");
  await tab("Écarts");
  await click("Article suivant");
  await screen.findByRole("heading", { name: elbow.designation });
  await click("Article précédent");
  expect(await screen.findByRole("checkbox", { name: "Reprendre K FO" })).not.toBeChecked();
  await click("Reprendre les réglages du catalogue");
  expect(hours).toHaveValue(0.1);
  expect(factor).toHaveValue(1.3);
  expect(panel("Écarts")).toHaveTextContent("1 écart");
  expect(writes).toEqual([]);
  await click("Annuler la reprise");
  expect(hours).toHaveValue(0.5);
  expect(factor).toHaveValue(1.3);
});

it("applies only the catalogue defaults on request, and restores the former values", async () => {
  const { user, click, tab, panel } = openKit();
  const factor = screen.getAllByLabelText("Coefficient FO")[0];
  await user.clear(factor);
  await user.type(factor, "1.3");
  const row = within(screen.getAllByTestId("assembly-item-row")[0]);
  await user.click(row.getByRole("button", { name: tube.reference }));
  await tab("Écarts");
  expect(panel("Écarts")).toHaveTextContent("1 écart");
  await click("Reprendre les réglages du catalogue");
  expect(factor).toHaveValue(1.1);
  await tab("Coût");
  await tab("Écarts");
  expect(buttonInComparison()).toBeVisible();
  await click("Article suivant");
  await within(panel("Écarts")).findByRole("row", { name: /Prix HT Sans prix Sans prix/ });
  expect(buttonInComparison()).toBeNull();
  await click("Article précédent");
  await screen.findByRole("button", { name: "Annuler la reprise" });
  await click("Annuler la reprise");
  expect(factor).toHaveValue(1.3);

  function buttonInComparison() {
    return within(panel("Écarts")).queryByRole("button", { name: "Annuler la reprise" });
  }
});

it("keeps the kit label visible when the catalogue uses a shorter designation", async () => {
  const { user, click } = openKit();
  await click("Détail de la ligne 1");
  const label = within(screen.getAllByTestId("assembly-item-row")[0]).getByLabelText("Désignation de la ligne *");
  await user.type(label, " · DN 20");
  const title = tube.designation + " · DN 20";
  await click(title);
  expect(await screen.findByText("Catalogue · " + tube.designation)).toBeVisible();
  expect(screen.getByRole("heading", { name: title })).toBeVisible();
});

it("keeps the existing line settings on a product save and never posts its price", async () => {
  const { user, button, click, tab, panel, onSubmit, writes } = openKit();
  await click(tube.designation);
  await waitFor(() => expect(button("Modifier l’article")).toBeEnabled());
  await click("Modifier l’article");
  const form = within(await screen.findByRole("dialog", { name: "Modifier l’article" }));
  const title = await form.findByDisplayValue(tube.designation);
  await user.type(title, " bis");
  const factor = screen.getByLabelText("K FO");
  await user.clear(factor);
  await user.type(factor, "1,4");
  await user.click(form.getByRole("button", { name: "Enregistrer" }));
  expect(await screen.findByRole("heading", { name: tube.designation + " bis" })).toBeVisible();
  expect(writes).toEqual([{ action: "update", id: tube.id, item: { designation: tube.designation + " bis", default_k_fo: 1.4 } }]);
  await tab("Écarts");
  expect(panel("Écarts")).toHaveTextContent("1 écart");
  await user.click(within(screen.getByRole("dialog", { name: "Article du kit" })).getByRole("button", { name: "Fermer" }));
  expect(await screen.findByRole("button", { name: tube.designation + " bis" })).toBeVisible();
  expect(screen.getAllByLabelText("Coefficient FO")[0]).toHaveValue(1.1);
  expect(onSubmit).not.toHaveBeenCalled();
});

it("blocks catalogue editing without permission and refuses incompatible units", async () => {
  const { button, click, tab, panel } = openKit({ canEdit: false, unit: "u" });
  await click(tube.designation);
  expect(await screen.findByText("Article en lecture seule.")).toBeVisible();
  expect(button("Modifier l’article")).toBeDisabled();
  await tab("Écarts");
  expect(panel("Écarts")).toHaveTextContent("Les unités diffèrent");
  expect(screen.queryByRole("button", { name: /Reprendre les réglages/ })).toBeNull();
});

it("keeps a failed edit in place and lets the user go back without saving the kit", async () => {
  const { user, button, click, onSubmit } = openKit({ reject: true });
  await click(tube.designation);
  await waitFor(() => expect(button("Modifier l’article")).toBeEnabled());
  await click("Modifier l’article");
  const form = within(await screen.findByRole("dialog", { name: "Modifier l’article" }));
  const title = await form.findByDisplayValue(tube.designation);
  await user.type(title, " bis");
  await user.click(form.getByRole("button", { name: "Enregistrer" }));
  expect(await screen.findByText("Modification refusée")).toBeVisible();
  expect(title).toHaveValue(tube.designation + " bis");
  await user.click(form.getByRole("button", { name: "Annuler" }));
  expect(await screen.findByRole("heading", { name: tube.designation })).toBeVisible();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("distinguishes a manually entered total from a per-unit time even at the same total", async () => {
  const { user, click, tab, panel } = openKit();
  const hours = screen.getAllByLabelText("Temps MO (h)")[0];
  await user.clear(hours);
  await user.type(hours, "0.1");
  await click(tube.designation);
  await tab("Écarts");
  expect(panel("Écarts")).toHaveTextContent("0,1 h au total");
  await click("Reprendre les réglages du catalogue");
  expect(panel("Écarts")).toHaveTextContent("0 écart");
  await user.keyboard("{Escape}");
  const qty = screen.getAllByLabelText("Quantité par défaut")[0];
  await user.clear(qty);
  await user.type(qty, "2");
  expect(hours).toHaveValue(0.2);
});
