import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const insert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/client", () => ({ createSupabaseBrowserClient: () => ({ from: () => ({ insert }) }) }));
vi.mock("@/lib/catalogue/supplier-items-client", () => ({
  fetchSupplyTypesWithPreferredSupplier: async () => [{ id: "famille-fictive", name: "Raccord" }],
}));

import { ProductCsvImport } from "./ProductCsvImport";

beforeEach(() => insert.mockReset());
afterEach(cleanup);

/** Picks a file saved in Windows-1252, as a French Excel does. */
async function pick(text: string) {
  render(<ProductCsvImport open onClose={() => {}} onImported={() => {}} />);
  const input = await screen.findByLabelText("Fichier CSV");
  await waitFor(() => expect(input).toHaveProperty("disabled", false));
  const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
  fireEvent.change(input, { target: { files: [new File([bytes], "articles.csv", { type: "text/csv" })] } });
}

it("shows the articles of a French Excel file with their accents, and an inch mark in each", async () => {
  await pick('Référence;Désignation;Prix HT\r\nA-1;Coude 1/2" coudé;2,00\r\nA-2;Vanne 1/2" à passage;3,00\r\n');

  const preview = await screen.findByRole("table");
  expect(within(preview).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1]!.textContent))
    .toEqual(['Coude 1/2" coudé', 'Vanne 1/2" à passage']);
});

it("names the row whose quote is never closed, and offers nothing to import", async () => {
  await pick('Désignation;Prix HT\r\nTube;2,00\r\n"Vanne;3,00\r\nCoude;4,00\r\n');

  expect(await screen.findByText("Le fichier CSV contient un guillemet non refermé (à partir de la ligne 3) : corrigez-le puis réessayez."))
    .toBeTruthy();
  expect(screen.getByRole("button", { name: "Importer" })).toHaveProperty("disabled", true);
});

it.each([
  [{ code: "23505", message: "PRODUCT_REFERENCE_CONFLICT" }, "Cette référence interne existe déjà. Choisissez une autre référence ou laissez le champ vide."],
  [{ code: "42501", message: 'new row violates row-level security policy for table "products"' },
    "L'ajout et la modification d'articles sont réservés aux administrateurs et aux ingénieurs."],
  [{ code: "23514", message: "PRODUCT_SUPPLY_TYPE_INVALID" }, "Cette famille n’existe pas dans votre référentiel."],
  [{ code: "", message: "TypeError: Failed to fetch" }, "Connexion interrompue. L’enregistrement a peut-être eu lieu : vérifiez avant de recommencer."],
])("says in French why the articles were not added (%o)", async (error, message) => {
  insert.mockResolvedValue({ error });
  await pick("Référence;Désignation\r\nA-1;Tube\r\n");
  fireEvent.click(await screen.findByRole("button", { name: "Importer (1)" }));

  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.queryByText(new RegExp(error.message.slice(0, 12)))).toBeNull();
});
