import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";

import { CostingWorkbookImport } from "./CostingWorkbookImport";

/**
 * Failure modes of correcting while the preview is computed (lot 5), written before the code. The workbook and its
 * articles are invented; the network is the only stub, and the test decides when each preview is answered.
 *  1. A cell cannot be corrected, nor Enter move to the next row's cell, until the preview of the last correction
 *     is back: on a sheet of thousands of rows the office corrects one cell, waits, then the next.
 *  2. Two corrections one after the other are not both in the rows the preview and the import read.
 *  3. The import, or its recap, is offered on the preview of an earlier correction; nothing says why it waits.
 *  4. The answer of an earlier correction, arriving after the latest, replaces it on screen.
 *  5. A failure of an earlier request is shown; a failure of the latest is not.
 */

const HEADERS = ["ID", "Caractéristique", "Matériau", "Unité", "PR. FO", "Type FO", "Type_ligne"];
const SHEET_ROWS = [
  HEADERS,
  ["TUBE-20", "Tube", "Inox 304L soudé", "ml", 12.5, "I4L", "Art"],
  ["TUBE-25", "Tube", "Inox 304L soudé", "ml", 14.5, "I4L", "Art"],
  ["TUBE-32", "Tube", "Inox 304L soudé", "ml", 16.5, "I4L", "Art"],
];
const TUBE_TYPE = "a0000000-0000-4000-8000-000000000001";

function report(newArticles = 3): CostingWorkbookImportReport {
  return {
    confirmed: false, articles: 3, new_articles: newArticles,
    proposed_articles: [2, 3, 4].slice(0, newArticles).map((row) => ({ row, without_supply_type: false })),
    supply_types: [{ id: TUBE_TYPE, code: "tube", name: "Tube" }], catalogue_differences: [],
    already_in_catalogue: 3 - newArticles, without_supply_type: 0, supplier_references_not_imported: 0, issues: [], issue_count: 0, sections: 0,
  };
}

function workbook() {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(SHEET_ROWS), "All_data");
  const bytes = XLSX.write(book, { bookType: "xlsm", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], "bible-chiffrage.xlsm");
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Sent = { body: { rows: unknown[][]; confirm: boolean }; signal: AbortSignal | null | undefined; answer: (response: Response) => void };
const sent: Sent[] = [];
/** Answered at once: the first preview of the file. The others wait for the test, whatever their abort. */
let answerAtOnce = true;
const fetchMock = vi.fn<typeof fetch>((input, init) => {
  if (String(input) !== "/api/catalogue/workbook-import") return Promise.resolve(respond(200, { ok: true, data: { items: [] } }));
  return new Promise<Response>((resolve, reject) => {
    const entry = { body: JSON.parse(String(init?.body)), signal: init?.signal, answer: resolve };
    sent.push(entry);
    if (answerAtOnce || entry.body.confirm) resolve(respond(200, { ok: true, data: report() }));
    // The browser rejects an aborted fetch; the server may still have answered it.
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
});

async function openPreview(user: ReturnType<typeof userEvent.setup>) {
  render(<CostingWorkbookImport catalogueHref="/dashboard/products" draftsHref="/dashboard/products?catalogue_status=draft" onImported={vi.fn()} />);
  await user.upload(screen.getByLabelText("Fichier Excel"), workbook());
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
  const table = await screen.findByRole("table", { name: "Articles proposés en brouillon" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Importer 3 articles en brouillon" })).toBeEnabled());
  answerAtOnce = false;
  return table;
}

/** The editor opens on the cell's value: it is replaced, then sent with Enter. */
async function retype(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
  const input = screen.getByLabelText(label);
  await user.clear(input);
  await user.type(input, `${value}{Enter}`);
}

const previews = () => sent.filter(({ body }) => !body.confirm);

describe("CostingWorkbookImport, corrections while the preview is computed", () => {
  beforeEach(() => {
    window.localStorage.clear();
    sent.length = 0;
    answerAtOnce = true;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("corrects two cells in a row without waiting, and imports both on the preview of the latest (1, 2, 3)", async () => {
    const user = userEvent.setup();
    const table = await openPreview(user);

    await user.click(within(table).getByRole("button", { name: "Corriger la cellule B2" }));
    await retype(user, "Nouvelle valeur de la cellule B2", "Tube inox DN20");
    // Enter moves to the same column on the next row at once, ready to correct.
    const next = within(table).getByRole("button", { name: "Corriger la cellule B3" });
    await waitFor(() => expect(next).toHaveFocus());
    expect(next).toBeEnabled();
    expect(screen.getByText("Mise à jour de l’aperçu…")).toBeVisible();
    const importButton = screen.getByRole("button", { name: "Importer 3 articles en brouillon" });
    expect(importButton).toBeDisabled();
    expect(importButton).toHaveAccessibleDescription("Mise à jour de l’aperçu…");
    expect(screen.getByRole("button", { name: "Changer de fichier Excel" })).toBeDisabled();
    expect(screen.getAllByText("L’aperçu se met à jour.")[0]).toBeVisible();

    await user.keyboard("{Enter}");
    await retype(user, "Nouvelle valeur de la cellule B3", "Tube inox DN25");
    // The second correction is on screen before any answer.
    expect(within(table).getByRole("button", { name: "Corriger la cellule B3" })).toHaveTextContent("Tube inox DN25");

    await waitFor(() => expect(previews().length).toBeGreaterThan(1));
    const latest = () => previews().at(-1)!;
    await waitFor(() => expect(latest().body.rows[2]?.[1]).toBe("Tube inox DN25"));
    expect(latest().body.rows[1]?.[1]).toBe("Tube inox DN20");
    // Every earlier request still in flight was aborted.
    expect(previews().slice(1, -1).every(({ signal }) => signal?.aborted)).toBe(true);
    expect(importButton).toBeDisabled();

    latest().answer(respond(200, { ok: true, data: report() }));
    await waitFor(() => expect(importButton).toBeEnabled());
    expect(screen.queryByText("Mise à jour de l’aperçu…")).not.toBeInTheDocument();

    await user.click(importButton);
    const recap = await screen.findByRole("alertdialog");
    await user.click(within(recap).getByRole("button", { name: "Importer 3 articles en brouillon" }));
    await waitFor(() => expect(sent.some(({ body }) => body.confirm)).toBe(true));
    const confirmed = sent.find(({ body }) => body.confirm)!;
    expect(confirmed.body.rows[1]?.[1]).toBe("Tube inox DN20");
    expect(confirmed.body.rows[2]?.[1]).toBe("Tube inox DN25");
  });

  it("never shows the answer of an earlier correction, even when it arrives last (4)", async () => {
    const user = userEvent.setup();
    const table = await openPreview(user);

    await user.click(within(table).getByRole("button", { name: "Corriger la cellule B2" }));
    await retype(user, "Nouvelle valeur de la cellule B2", "Tube A");
    await waitFor(() => expect(previews()).toHaveLength(2));
    const earlier = previews()[1];

    // Corrected again once the first request is on its way: a second request replaces it.
    await user.click(within(table).getByRole("button", { name: "Corriger la cellule B4" }));
    await retype(user, "Nouvelle valeur de la cellule B4", "Tube B");
    await waitFor(() => expect(previews()).toHaveLength(3));
    expect(earlier.signal?.aborted).toBe(true);

    previews()[2].answer(respond(200, { ok: true, data: report(2) }));
    await screen.findByRole("button", { name: "Importer 2 articles en brouillon" });
    // The server answers the earlier request all the same, afterwards.
    earlier.answer(respond(200, { ok: true, data: report(3) }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("button", { name: "Importer 2 articles en brouillon" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Importer 3 articles en brouillon" })).not.toBeInTheDocument();
  });

  it("says the failure of the latest preview only (5)", async () => {
    const user = userEvent.setup();
    const table = await openPreview(user);

    await user.click(within(table).getByRole("button", { name: "Corriger la cellule B2" }));
    await retype(user, "Nouvelle valeur de la cellule B2", "Tube A");
    await waitFor(() => expect(previews()).toHaveLength(2));
    await user.click(within(table).getByRole("button", { name: "Corriger la cellule B4" }));
    await retype(user, "Nouvelle valeur de la cellule B4", "Tube B");
    await waitFor(() => expect(previews()).toHaveLength(3));

    previews()[1].answer(respond(500, { ok: false, error: { code: "INTERNAL_ERROR", message: "Erreur de l’aperçu ancien." } }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("Erreur de l’aperçu ancien.")).not.toBeInTheDocument();
    expect(screen.getByText("Mise à jour de l’aperçu…")).toBeVisible();

    previews()[2].answer(respond(500, { ok: false, error: { code: "INTERNAL_ERROR", message: "Erreur du dernier aperçu." } }));
    expect(await screen.findByText("Erreur du dernier aperçu.")).toBeVisible();
    expect(screen.queryByText("Mise à jour de l’aperçu…")).not.toBeInTheDocument();
  });

  it("says both the update and the cell being typed in, and why each waiting button waits (3, accessibility)", async () => {
    const user = userEvent.setup();
    const table = await openPreview(user);

    await user.click(within(table).getByRole("button", { name: "Corriger la cellule B2" }));
    await retype(user, "Nouvelle valeur de la cellule B2", "Tube A");
    await waitFor(() => expect(within(table).getByRole("button", { name: "Corriger la cellule B3" })).toHaveFocus());
    await user.keyboard("{Enter}");
    await user.type(screen.getByLabelText("Nouvelle valeur de la cellule B3"), " en cours");

    expect(screen.getByText("Mise à jour de l’aperçu…")).toBeVisible();
    expect(screen.getByText("Validez ou annulez la cellule en cours de correction.")).toBeVisible();
    for (const name of ["Changer de fichier Excel", "Actualiser l’aperçu"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
      expect(screen.getByRole("button", { name })).toHaveAccessibleDescription("L’aperçu se met à jour.");
    }
    expect(screen.getByRole("tab", { name: "Références fournisseur" })).toHaveAccessibleDescription("Mise à jour de l’aperçu…");
    await user.click(screen.getByRole("button", { name: "Plus · Autres actions sur le classeur" }));
    const corrections = await screen.findByRole("menuitem", { name: "Lire un fichier de corrections" });
    expect(corrections).toHaveAttribute("aria-disabled", "true");
    expect(corrections).toHaveAccessibleDescription("L’aperçu se met à jour.");
  });
});
