import { useState, type ReactNode } from "react";

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogueImportBatch, CatalogueImportBatchPage } from "@/lib/catalogue/import-review-contract";

const role = vi.hoisted(() => ({ current: "admin" as "admin" | "engineer" }));
vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ profile: { tenant_role: role.current } }),
}));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate: vi.fn(() => Promise.resolve()) }) }));
// The import screen reduced to what moves the recent imports: above the file picker, then under the page once a
// file is read.
vi.mock("@/components/products/CostingWorkbookImport", () => ({
  CostingWorkbookImport: function ImportScreen({ recentImports }: { recentImports: (placement: "first" | "last") => ReactNode }) {
    const [read, setRead] = useState(false);
    return (
      <>
        {read ? null : <div data-testid="first">{recentImports("first")}</div>}
        <button type="button" onClick={() => setRead(true)}>Lire un fichier</button>
        {read ? <div data-testid="last">{recentImports("last")}</div> : null}
      </>
    );
  },
}));

import { ConfirmProvider } from "@/components/feedback/confirm-provider";

import { ImportBatchesPanel as Panel, useImportBatches } from "./ImportBatchesPanel";
import WorkbookImportWorkspace from "./WorkbookImportWorkspace";

/** The panel with its own list, as each test needs one. */
function ImportBatchesPanel({ refreshKey, onChanged, draftsHref, shown }: Readonly<{
  refreshKey: number; onChanged: () => void | Promise<void>; draftsHref: string; shown?: number;
}>) {
  return <Panel batches={useImportBatches({ refreshKey, onChanged })} draftsHref={draftsHref} shown={shown} />;
}

/**
 * Failure modes of the recent imports of the costing workbook (TI-711), written before the code.
 *  1. The drafts of an import can only be validated one by one; or an engineer is offered a validation the
 *     database reserves to administrators.
 *  2. An import cannot be undone, is undone without a confirmation, or by a member who may not.
 *  3. What the server left out (incomplete drafts, articles kept) is not said.
 *  4. An undone import still offers its actions; the list is not read again after an import.
 *  6. (lot 4a) The undo dialog offers « Annuler » next to « Annuler l’import »; a list that cannot be read shows
 *     nothing at all, and no way to read it again.
 *  7. (lot 5) Moved under the page once a file is read, the list is read again, or the message of a validation still
 *     running when it moved is lost.
 *  5. An undo keeps what somebody used (a draft priced in an estimate, a reference with a price): the import
 *     reads « annulé » as if nothing were left, and offers nothing for the drafts or references it still holds.
 */

const batch = (extra: Partial<CatalogueImportBatch>): CatalogueImportBatch => ({
  id: "b0000000-0000-4000-8000-000000000001", kind: "workbook_articles", source_name: "bible-chiffrage.xlsm",
  created_at: "2026-11-25T10:00:00.000Z", undo_started_at: null, undone_at: null, total: 12, open: 10, can_undo: true, template: null,
  ...extra,
});
const REFERENCES = "b0000000-0000-4000-8000-000000000002";
const TEMPLATE = "b0000000-0000-4000-8000-000000000009";
const templateBatch = (extra: Partial<CatalogueImportBatch> = {}) => batch({
  id: TEMPLATE, kind: "product_price_template", source_name: "bible-v3.xlsx", total: 2500, open: 0,
  template: { created_products: 2400, updated_products: 100, created_prices: 1800, skipped_prices: 3 }, ...extra,
});

type Sent = { url: string; method: string; body: unknown };
const sent: Sent[] = [];
let batches: CatalogueImportBatch[] = [];
let olderPage: CatalogueImportBatchPage | null;
const CURSOR = "2026-11-25T10:00:00.123456+00:00,b0000000-0000-4000-8000-000000000001";
const OLDER = "b0000000-0000-4000-8000-000000000005";
const OLDER_URL = `/api/catalogue/import-batches?${new URLSearchParams({ cursor: CURSOR })}`;
const fetchMock = vi.fn<typeof fetch>((input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
  const answer = (data: unknown) => Promise.resolve(new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { "content-type": "application/json" } }));
  if (url === "/api/products/bulk") return answer({ action: "validate", validated: 8, incomplete: 2, skipped: 1 });
  if (url.endsWith(`${TEMPLATE}/undo`)) return answer({ deleted: 2400, kept: 0, restored: 100, deleted_prices: 1800 });
  if (url.endsWith("/undo")) return answer({ deleted: 9, kept: 1 });
  if (url === OLDER_URL) return answer(olderPage);
  return answer({ items: batches, next_cursor: olderPage ? CURSOR : null });
});
const posts = () => sent.filter((call) => call.method === "POST");

function renderPanel(refreshKey = 0) {
  const onChanged = vi.fn();
  const view = render(<ImportBatchesPanel refreshKey={refreshKey} draftsHref="/dashboard/products?catalogue_status=draft" onChanged={onChanged} />);
  return { ...view, onChanged };
}

describe("ImportBatchesPanel", () => {
  beforeEach(() => {
    sent.length = 0;
    role.current = "admin";
    olderPage = null;
    batches = [
      batch({}),
      batch({ id: REFERENCES, kind: "workbook_supplier_references", total: 40, open: 35 }),
      batch({ id: "b0000000-0000-4000-8000-000000000003", undone_at: "2026-11-24T10:00:00.000Z", total: 0, open: 0 }),
    ];
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens just the selected batch of drafts", async () => {
    const ids = [batch({}).id, "b0000000-0000-4000-8000-000000000009"];
    batches = ids.map(id => batch({ id }));
    renderPanel();
    const links = await screen.findAllByRole("link", { name: "Voir les brouillons" });
    expect(links.map(link => link.getAttribute("href"))).toEqual(ids.map(id =>
      `/dashboard/products?catalogue_status=draft&import_batch=${id}`));
  });

  it("validates the complete drafts of an import together, and says how many stay to complete (1, 3)", async () => {
    const user = userEvent.setup();
    const { onChanged } = renderPanel();
    const [articles, references, undone] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");
    expect(articles).toHaveTextContent("bible-chiffrage.xlsm · 12 articles, dont 10 encore en brouillon");
    expect(within(references).getByRole("link", { name: "Vérifier les références" }))
      .toHaveAttribute("href", `/dashboard/products/supplier-references?import_batch_id=${REFERENCES}`);
    // An undone import is history: nothing left to do on it (4).
    expect(within(undone).queryByRole("button")).not.toBeInTheDocument();

    await user.click(within(articles).getByRole("button", { name: "Valider les brouillons complets" }));
    await waitFor(() => expect(posts()).toEqual([{ url: "/api/products/bulk", method: "POST", body: { action: "validate", import_batch_id: batch({}).id } }]));
    expect(await screen.findByText("8 brouillons validés. 2 brouillons incomplets à compléter. 1 article ignoré.")).toBeVisible();
    expect(onChanged).toHaveBeenCalledTimes(1);
    // The list is read again: the counts on screen are the server's.
    await waitFor(() => expect(sent.filter((call) => call.url === "/api/catalogue/import-batches")).toHaveLength(2));
  });

  // 8. A template import (« modèle produits et tarifs ») is listed with what it did, leads to its articles, and is undone
  //    as a whole once confirmed; once undone it offers nothing.
  it("lists a template import with its counts and an undo of the whole import (8)", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    batches = [templateBatch(), templateBatch({ id: "b0000000-0000-4000-8000-000000000010", undone_at: "2026-12-09T11:00:00.000Z" })];
    const { onChanged } = renderPanel();
    const [template, undone] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");

    expect(template).toHaveTextContent("Produits et tarifs");
    expect(template).toHaveTextContent("bible-v3.xlsx · 2 400 articles créés, 100 mis à jour · 1 800 tarifs ajoutés");
    expect(within(template).getByRole("link", { name: "Voir ces articles" }))
      .toHaveAttribute("href", `/dashboard/products?import_batch=${TEMPLATE}`);
    expect(within(template).queryByRole("button", { name: "Valider les brouillons complets" })).not.toBeInTheDocument();
    expect(within(undone).queryByRole("button")).not.toBeInTheDocument();
    expect(within(undone).queryByRole("link")).not.toBeInTheDocument();

    await user.click(within(template).getByRole("button", { name: "Annuler l’import" }));
    expect(confirm).toHaveBeenCalledWith("Annuler cet import de produits et tarifs ?");
    await waitFor(() => expect(posts().map((call) => call.url)).toEqual([`/api/catalogue/import-batches/${TEMPLATE}/undo`]));
    expect(await screen.findByText(
      "Import annulé : 2 400 articles supprimés, 100 articles remis à leurs valeurs précédentes, 1 800 tarifs supprimés.",
    )).toBeVisible();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("undoes an import only once confirmed, and says what was kept (2, 3)", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    renderPanel();
    const [articles] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");

    await user.click(within(articles).getByRole("button", { name: "Annuler l’import" }));
    expect(confirm).toHaveBeenCalledWith("Annuler cet import d’articles ?");
    expect(posts()).toEqual([]);

    await user.click(within(articles).getByRole("button", { name: "Annuler l’import" }));
    await waitFor(() => expect(posts().map((call) => call.url)).toEqual([`/api/catalogue/import-batches/${batch({}).id}/undo`]));
    expect(await screen.findByText("Import annulé : 9 brouillons supprimés. 1 conservé.")).toBeVisible();
  });

  it("says what an undone import kept, and still offers to see and validate its drafts (5)", async () => {
    const KEPT = "b0000000-0000-4000-8000-000000000006";
    const KEPT_REFERENCES = "b0000000-0000-4000-8000-000000000007";
    const undone = { undo_started_at: "2026-11-25T11:00:00.000Z", undone_at: "2026-11-25T11:00:05.000Z", can_undo: false };
    batches = [
      batch({ id: KEPT, ...undone, total: 40, open: 38 }),
      batch({ id: KEPT_REFERENCES, kind: "workbook_supplier_references", ...undone, total: 3, open: 1 }),
      // Everything kept was validated since: only the count is left to say.
      batch({ id: "b0000000-0000-4000-8000-000000000008", ...undone, total: 1, open: 0 }),
      batch({ id: "b0000000-0000-4000-8000-000000000009", ...undone, total: 0, open: 0 }),
    ];
    const user = userEvent.setup();
    renderPanel();
    const [articles, references, validated, emptied] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");

    expect(within(articles).getByText("Annulé, 40 articles gardés")).toBeVisible();
    expect(articles).toHaveTextContent("40 articles, dont 38 encore en brouillon");
    expect(within(articles).getByRole("link", { name: "Voir les brouillons" })).toHaveAttribute("href", `/dashboard/products?catalogue_status=draft&import_batch=${KEPT}`);
    // Nothing is left to undo: the undo already removed what it could.
    expect(within(articles).queryByRole("button", { name: "Annuler l’import" })).not.toBeInTheDocument();
    expect(within(references).getByText("Annulé, 3 références gardées")).toBeVisible();
    expect(within(references).getByRole("link", { name: "Vérifier les références" }))
      .toHaveAttribute("href", `/dashboard/products/supplier-references?import_batch_id=${KEPT_REFERENCES}`);
    expect(within(validated).getByText("Annulé, 1 article gardé")).toBeVisible();
    expect(within(validated).queryByRole("link")).not.toBeInTheDocument();
    expect(within(emptied).getByText("Annulé")).toBeVisible();
    expect(within(emptied).queryByRole("link")).not.toBeInTheDocument();

    await user.click(within(articles).getByRole("button", { name: "Valider les brouillons complets" }));
    await waitFor(() => expect(posts()).toEqual([{ url: "/api/products/bulk", method: "POST", body: { action: "validate", import_batch_id: KEPT } }]));
  });

  it("offers to finish an interrupted undo even when all its articles have been deleted", async () => {
    batches = [batch({ undo_started_at: "2026-11-25T11:00:00.000Z", total: 0, open: 0 })];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    renderPanel();

    expect(await screen.findByText("Annulation en cours")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Annuler l’import" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(posts().map((call) => call.url)).toEqual([`/api/catalogue/import-batches/${batch({}).id}/undo`]));
  });

  it("does not offer to validate the drafts of an import while it is being undone", async () => {
    batches = [batch({ undo_started_at: "2026-11-25T11:00:00.000Z", total: 12, open: 10 })];
    renderPanel();
    const [articles] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");

    expect(within(articles).getByText("Annulation en cours")).toBeVisible();
    // The server refuses it until the undo is finished: the undo is what is left to do.
    expect(within(articles).queryByRole("button", { name: "Valider les brouillons complets" })).not.toBeInTheDocument();
    expect(within(articles).getByRole("link", { name: "Voir les brouillons" })).toBeVisible();
    expect(within(articles).getByRole("button", { name: "Annuler l’import" })).toBeEnabled();
  });

  it("offers an engineer neither the validation nor an undo that is not theirs (1, 2)", async () => {
    role.current = "engineer";
    batches = [batch({ can_undo: false })];
    renderPanel();
    const [articles] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");
    expect(within(articles).getByRole("link", { name: "Voir les brouillons" })).toBeVisible();
    expect(within(articles).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("La validation des brouillons est réservée aux administrateurs.")).toBeVisible();
  });

  it("appends older imports and keeps them available after an action", async () => {
    const user = userEvent.setup();
    olderPage = { items: [batch({ id: OLDER, source_name: "classeur-ancien.xlsx" })], next_cursor: null };
    renderPanel();
    const more = await screen.findByRole("button", { name: "Afficher les imports plus anciens" });
    await user.click(more);

    const list = within(screen.getByRole("list", { name: "Imports récents" }));
    await waitFor(() => expect(list.getAllByRole("listitem")).toHaveLength(4));
    const rows = list.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("bible-chiffrage.xlsm");
    expect(rows[3]).toHaveTextContent("classeur-ancien.xlsx");
    expect(more).not.toBeInTheDocument();
    await user.click(within(rows[3]).getByRole("button", { name: "Valider les brouillons complets" }));
    expect(posts()).toEqual([{ url: "/api/products/bulk", method: "POST", body: { action: "validate", import_batch_id: OLDER } }]);
    await waitFor(() => expect(sent.filter((call) => call.url === OLDER_URL)).toHaveLength(2));
    expect(list.getAllByRole("listitem")[3]).toHaveTextContent("classeur-ancien.xlsx");
  });

  it("shows the first imports only above the file picker, and the others on request (lot 4b)", async () => {
    const user = userEvent.setup();
    olderPage = { items: [batch({ id: OLDER, source_name: "classeur-ancien.xlsx" })], next_cursor: null };
    render(<ImportBatchesPanel refreshKey={0} draftsHref="/dashboard/products?catalogue_status=draft" onChanged={vi.fn()} shown={2} />);
    const list = within(await screen.findByRole("list", { name: "Imports récents" }));
    expect(list.getAllByRole("listitem")).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Afficher 1 autre import" }));
    expect(list.getAllByRole("listitem")).toHaveLength(3);

    // Older imports, asked for from the short list, come with the whole list.
    await user.click(screen.getByRole("button", { name: "Afficher les imports plus anciens" }));
    await waitFor(() => expect(list.getAllByRole("listitem")).toHaveLength(4));
  });

  it("reads the list again after an import, and shows nothing without imports (4)", async () => {
    batches = [];
    const { rerender, container } = renderPanel(0);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(container).toBeEmptyDOMElement();

    batches = [batch({})];
    rerender(<ImportBatchesPanel refreshKey={1} draftsHref="/dashboard/products?catalogue_status=draft" onChanged={vi.fn()} />);
    expect(await screen.findByRole("list", { name: "Imports récents" })).toBeVisible();
  });

  it("names the way out of the undo dialog « Garder l’import », and keeps the import when chosen (6)", async () => {
    const user = userEvent.setup();
    render(<ConfirmProvider>
      <ImportBatchesPanel refreshKey={0} draftsHref="/dashboard/products?catalogue_status=draft" onChanged={vi.fn()} />
    </ConfirmProvider>);
    const [articles] = within(await screen.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");

    await user.click(within(articles).getByRole("button", { name: "Annuler l’import" }));
    const dialog = within(await screen.findByRole("alertdialog", { name: "Annuler cet import d’articles ?" }));
    expect(dialog.getByRole("button", { name: "Annuler l’import" })).toBeVisible();
    expect(dialog.queryByRole("button", { name: "Annuler" })).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Garder l’import" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(posts()).toEqual([]);
  });

  it("says when the list cannot be read, and reads it again on request (6)", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response(
      JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "Impossible de lire les imports." } }),
      { status: 500, headers: { "content-type": "application/json" } },
    )));
    renderPanel();

    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("Impossible de lire les imports.");
    expect(screen.queryByRole("list", { name: "Imports récents" })).not.toBeInTheDocument();

    await user.click(within(failure).getByRole("button", { name: "Réessayer" }));

    expect(await screen.findByRole("list", { name: "Imports récents" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps its list and a running validation's message when the import screen moves it (7)", async () => {
    const user = userEvent.setup();
    let finish: (response: Response) => void = () => {};
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url === "/api/products/bulk") return new Promise((resolve) => { finish = resolve; });
      return Promise.resolve(new Response(JSON.stringify({ ok: true, data: { items: batches, next_cursor: null } }), { status: 200 }));
    });
    render(<WorkbookImportWorkspace />);
    const first = within(await screen.findByTestId("first"));
    const [articles] = within(await first.findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");
    const reads = sent.filter((call) => call.method === "GET").length;

    await user.click(within(articles).getByRole("button", { name: "Valider les brouillons complets" }));
    await user.click(screen.getByRole("button", { name: "Lire un fichier" }));
    const last = within(screen.getByTestId("last"));
    expect(last.getByRole("list", { name: "Imports récents" })).toBeVisible();
    // Moved, the list is not read again, and the validation still runs.
    expect(sent.filter((call) => call.method === "GET")).toHaveLength(reads);
    expect(within(last.getAllByRole("listitem")[0]).getByRole("button", { name: "Valider les brouillons complets" })).toBeDisabled();

    finish(new Response(JSON.stringify({ ok: true, data: { action: "validate", validated: 8, incomplete: 2, skipped: 1 } }), { status: 200 }));
    expect(await last.findByText(/8 brouillons validés/)).toBeVisible();
  });
});
