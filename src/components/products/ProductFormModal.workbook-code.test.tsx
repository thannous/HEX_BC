import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import { ProductFormModal, type ProductRecord } from "@/components/products/ProductFormModal";

/**
 * Failure modes of the code an article was imported under, on its sheet (lot 9). The article is invented.
 *  1. The sheet does not show the code every import of the workbook recognises the article by.
 *  2. A member who is not an administrator is offered to forget it (the server refuses them).
 *  3. The code is forgotten without a confirmation that says what follows, or anything else is sent with it.
 *  4. A refusal is shown as success; the code stays shown once forgotten.
 *  5. The catalogue's page, which lists articles without the code, hides it: the sheet does not read it.
 *  6. A code that is the article's reference (every draft is created so) is offered to be forgotten: forgetting it
 *     would change nothing.
 *  7. Once forgotten, the focus is lost with the button, or the status sentence is not announced.
 */

const PRODUCT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const CATALOGUE_READ = `/api/catalogue?id=${PRODUCT_ID}&include_inactive=true&limit=1`;

const PRODUCT: ProductRecord = {
  id: PRODUCT_ID,
  created_at: "2026-11-10T08:00:00.000Z",
  reference: "PLB-0012",
  designation: "Tube cuivre 12",
  unit: "ml",
  unit_price_cents: 420,
  is_active: true,
  catalogue_status: "validated",
  supply_type_id: null,
  workbook_source_reference: "A-12",
};

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply> = {};
const sent: Array<{ url: string; body: unknown }> = [];
const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
  const key = `${init?.method ?? "GET"} ${input}`;
  if (init?.body) sent.push({ url: input, body: JSON.parse(String(init.body)) });
  const reply = routes[key] ?? { status: 404, body: { ok: false, error: { code: "NOT_FOUND", message: "Introuvable." } } };
  return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
});

function renderForm(product: ProductRecord, canChangeReference: boolean) {
  render(
    <ConfirmProvider>
      <ProductFormModal
        open
        product={product}
        isSaving={false}
        error={null}
        supplyTypes={[]}
        canChangeReference={canChangeReference}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
      />
    </ConfirmProvider>,
  );
}

describe("ProductFormModal, code d’import", () => {
  beforeEach(() => {
    routes = {};
    sent.length = 0;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lets an administrator forget the code after a confirmation that says what follows (1, 3, 4)", async () => {
    const user = userEvent.setup();
    routes["POST /api/products"] = { status: 200, body: { ok: true, data: { item: { id: PRODUCT_ID } } } };
    renderForm(PRODUCT, true);
    // The status region is there, empty, before its sentence (7).
    const statusesBefore = screen.getAllByRole("status");

    expect(screen.getByText("Code d’import :", { exact: false })).toHaveTextContent("Code d’import : A-12");
    await user.click(screen.getByRole("button", { name: "Oublier ce code" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Oublier le code d’import « A-12 » ?");
    expect(dialog).toHaveTextContent("La prochaine importation de ce code proposera un nouvel article.");
    expect(sent).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Oublier ce code" }));

    expect(await screen.findByText("Code d’import oublié.")).toBeVisible();
    const status = screen.getAllByRole("status").find((element) => element.textContent === "Code d’import oublié.");
    expect(status && statusesBefore.includes(status)).toBe(true);
    // The focus goes to the sentence that replaced the button (7).
    await waitFor(() => expect(status).toHaveFocus());
    expect(sent).toEqual([{
      url: "/api/products",
      body: { action: "update", id: PRODUCT_ID, item: { workbook_source_reference: null } },
    }]);
    expect(screen.queryByText("Code d’import :", { exact: false })).not.toBeInTheDocument();
  });

  it("keeps the code and says the server's refusal (4)", async () => {
    const user = userEvent.setup();
    routes["POST /api/products"] = {
      status: 403,
      body: { ok: false, error: { code: "FORBIDDEN", message: "Seul un administrateur peut faire oublier le code d’import d’un article." } },
    };
    renderForm(PRODUCT, true);

    await user.click(screen.getByRole("button", { name: "Oublier ce code" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Oublier ce code" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Seul un administrateur peut faire oublier le code d’import d’un article.");
    expect(screen.getByText("Code d’import :", { exact: false })).toHaveTextContent("A-12");
  });

  it("shows the code to another member without offering to forget it (2)", () => {
    renderForm(PRODUCT, false);

    expect(screen.getByText("Code d’import :", { exact: false })).toHaveTextContent("A-12");
    expect(screen.queryByRole("button", { name: "Oublier ce code" })).not.toBeInTheDocument();
  });

  it.each([
    ["the reference itself", "PLB-0012", "PLB-0012"],
    ["in another case and spacing", " plb-0012 ", "PLB-0012"],
    ["with a trailing space and in another case", "a-12 ", "A-12"],
  ])("shows nothing while the code is the article's reference, %s (6)", (_case, code, reference) => {
    renderForm({ ...PRODUCT, reference, workbook_source_reference: code }, true);

    expect(screen.queryByText("Code d’import :", { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Oublier ce code" })).not.toBeInTheDocument();
  });

  it("offers to forget a code that is the reference only under an earlier import's prefix: a list reads them as two (6)", () => {
    renderForm({ ...PRODUCT, reference: "A-12", workbook_source_reference: "DB_Tarif__A-12" }, true);

    expect(screen.getByText("Code d’import :", { exact: false })).toHaveTextContent("Code d’import : DB_Tarif__A-12");
    expect(screen.getByRole("button", { name: "Oublier ce code" })).toBeVisible();
  });

  it("reads the reference with the code of an article listed without it, and shows nothing when they are one (6)", async () => {
    routes[`GET ${CATALOGUE_READ}`] = {
      status: 200,
      body: { ok: true, data: { items: [{ ...PRODUCT, reference: "A-12", workbook_source_reference: "A-12" }] } },
    };
    const listed: ProductRecord = { ...PRODUCT, reference: "A-12" };
    delete listed.workbook_source_reference;
    renderForm(listed, true);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(CATALOGUE_READ, expect.anything()));
    expect(screen.queryByText("Code d’import :", { exact: false })).not.toBeInTheDocument();
  });

  it("shows nothing for an article without a code (1)", () => {
    renderForm({ ...PRODUCT, workbook_source_reference: null }, true);

    expect(screen.queryByText("Code d’import :", { exact: false })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(CATALOGUE_READ, expect.anything());
  });

  it("reads the code of an article listed without it (5)", async () => {
    routes[`GET ${CATALOGUE_READ}`] = {
      status: 200,
      body: { ok: true, data: { items: [{ ...PRODUCT, workbook_source_reference: "A-12" }] } },
    };
    // As the catalogue's page lists it: without the column.
    const listed: ProductRecord = { ...PRODUCT };
    delete listed.workbook_source_reference;
    renderForm(listed, true);

    await waitFor(() => expect(screen.getByText("Code d’import :", { exact: false })).toHaveTextContent("A-12"));
    expect(screen.getByRole("button", { name: "Oublier ce code" })).toBeVisible();
  });
});
