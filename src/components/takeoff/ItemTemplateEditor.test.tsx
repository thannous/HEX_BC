import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";

import { ItemTemplateEditor } from "./ItemTemplateEditor";

// The company template an administrator corrects from a file (fictional lines). Ways it could mislead: a reference
// changed without the publication preview saying so, a new line taking the identifier of a retired one.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const published: ItemTemplateDefinition = { contract: 1, title: "Plomberie", families: [
  { id: "sanitaires", title: "Appareils sanitaires", lines: [
    { id: "lavabo", label: "Lavabo", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
  ] },
] };

function csvFile(name: string, text: string) {
  const file = new File([text], name, { type: "text/csv" });
  const bytes = new TextEncoder().encode(text);
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}

/** The live region that says `text` (the file input announces its own choice in another one). */
function statusSaying(container: HTMLElement, text: string) {
  return within(container).getAllByRole("status").filter((status) => status.textContent?.includes(text));
}

/** The system picker's input behind « Choisir un fichier »: what the iPad's file picker fills. */
function pickerOf(dialog: HTMLElement) {
  return dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
}

afterEach(cleanup);

describe("the company template corrected from a file", () => {
  it("shows the file's references and new lines in the publication preview, never reusing a retired identifier", async () => {
    render(<ItemTemplateEditor templateKey="plomberie" draft={null}
      published={{ version: 2, definition: published, publishedAt: "2026-12-01T08:00:00Z", usedLineIds: ["lavabo", "baignoire"] }} />);
    expect(screen.getByRole("button", { name: "Publier la version 3" })).toBeDisabled();
    expect(screen.getByText("Aucune modification à publier.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Importer un fichier" }));
    const dialog = await screen.findByRole("dialog", { name: "Importer un fichier" });
    fireEvent.change(pickerOf(dialog), { target: { files: [csvFile("bible.csv", [
      "Famille;ID poste;Référence;Désignation;Unité",
      "Appareils sanitaires;lavabo;Car.bri.250;Lavabo;u",
      "Appareils sanitaires;baignoire;K_Bai_170;Baignoire;u",
    ].join("\n"))] } });
    await within(dialog).findByText("Ligne 3 : ID poste « baignoire » retiré du gabarit : un nouvel identifiant est attribué.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Reprendre 2 postes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(screen.getByRole("textbox", { name: "Référence du poste lavabo" })).toHaveValue("Car.bri.250");
    expect(screen.getByRole("textbox", { name: "Référence du poste baignoire-2" })).toHaveValue("K_Bai_170");
    const preview = screen.getByRole("region", { name: /Aperçu de la publication/ });
    expect(within(preview).getByText("Ajouté : Baignoire")).toBeVisible();
    expect(within(preview).getByText("Modifié : Lavabo")).toBeVisible();
    expect(statusSaying(document.body,
      "2 postes repris de « bible.csv » (1 ajouté, 1 mis à jour).")).toHaveLength(1);
    expect(screen.getByText("Modifications non enregistrées.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer le brouillon" })).toBeEnabled();
  });
});
