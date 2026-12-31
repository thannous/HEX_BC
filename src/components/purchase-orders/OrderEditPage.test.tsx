import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import { formatEUR } from "@/lib/money";

/** The amount as the page writes it, spaces as the queries read them (no-break spaces normalised). */
const euros = (cents: number) => formatEUR(cents).replace(/\s/g, " ");

/**
 * Failure modes of the purchase order editor, written before it changed (TI-691, lot 2 « l'achat », delivery 3a). A
 * draft made from a material request has no site, prices from the retained quote (some for a lot) and request links;
 * the office adds the supplier's shipping or a discount. Each of these would order at another price or lose a line:
 *  1. the draft cannot be saved without a site, or a site choice replaces its delivery mode;
 *  2. a request line's price can be changed, or its total multiplies the price for 100 by the quantity;
 *  3. a « Port » or « Remise » line cannot be added, or asks for a unit and a quantity, or a discount is added to
 *     the total instead of subtracted;
 *  4. a save drops what the request line carries (its id is not sent back, its price changes), or sends a shipping
 *     line as an article, or without the unit every stored line has (one lump sum, « forfait »);
 *  5. an existing order (from an estimate, with a site) offers port and remise, or saves another payload than before;
 *  6. (#620) a member of two companies is offered the other company's suppliers or sites for this order;
 *  7. a draft whose site was archived since opens without its site, or loses it when saved.
 */

const ORDER_ID = "0b0b0b0b-0b0b-40b0-80b0-0b0b0b0b0b0b";
const ITEM_ID = "1c1c1c1c-1c1c-41c1-81c1-1c1c1c1c1c1c";
const SUPPLIER_ID = "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2";
const SITE_ID = "5e5e5e5e-5e5e-45e5-85e5-5e5e5e5e5e5e";
const LINE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
// The order's company, the member's active one, and a third company they also belong to.
const ORDER_TENANT_ID = "33333333-3333-4333-8333-333333333333";
const ACTIVE_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_TENANT_ID = "55555555-5555-4555-8555-555555555555";

const { push, rows, filters } = vi.hoisted(() => ({
  push: vi.fn(),
  rows: { order: null as unknown },
  /** The filters each picker read sent, by table. */
  filters: {} as Record<string, Array<[string, unknown]>>,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: ORDER_ID }),
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({
    tenantId: ACTIVE_TENANT_ID,
    profile: { full_name: "Camille Martin", job_title: "Acheteuse", phone: null, work_email: null },
  }),
}));
vi.mock("@/lib/purchase-orders/access", () => ({ assertCompletePurchaseOrderSnapshot: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: (table: string) => {
      // Row policies show a member of several companies the rows of each: only the page's filters narrow them.
      const stored: Array<Record<string, unknown>> =
        table === "suppliers"
          ? [
            { tenant_id: ORDER_TENANT_ID, id: SUPPLIER_ID, name: "Comptoir Bêta", address: null, postal_code: null, city: null, contact_name: null, phone: null, email: null },
            { tenant_id: OTHER_TENANT_ID, id: "a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0", name: "Négoce d'ailleurs", address: null, postal_code: null, city: null, contact_name: "Lou Autre", phone: "01 00 00 00 00", email: "lou@ailleurs.example" },
            { tenant_id: ACTIVE_TENANT_ID, id: "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1", name: "Fournisseur actif ailleurs", address: null, postal_code: null, city: null, contact_name: null, phone: null, email: null },
          ]
          : [
            { tenant_id: ORDER_TENANT_ID, id: SITE_ID, name: "Chantier Les Acacias", project_code: "AC-12", address: "8 rue des Acacias", postal_code: "38000", city: "Grenoble", contact_name: null, contact_phone: null },
            { tenant_id: OTHER_TENANT_ID, id: "b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0", name: "Chantier d'ailleurs", project_code: "AI-01", address: null, postal_code: null, city: null, contact_name: null, contact_phone: null },
          ];
      const sent: Array<[string, unknown]> = [];
      if (table !== "purchase_orders") filters[table] = sent;
      const answer = () =>
        table === "purchase_orders"
          ? { data: rows.order, error: null }
          : {
            data: stored
              .filter((row) => sent.every(([column, value]) => (row[column] ?? true) === value))
              .map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "tenant_id"))),
            error: null,
          };
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          sent.push([column, value]);
          return query;
        },
        order: async () => answer(),
        single: async () => answer(),
      };
      return query;
    },
  }),
}));

import EditOrderPage from "@/app/dashboard/orders/[id]/edit/page";

type Item = Record<string, unknown>;

function estimateItem(partial: Item = {}): Item {
  return {
    id: ITEM_ID,
    product_id: null,
    reference: "CD-50",
    source_estimate_item_id: "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1",
    source_selected_supplier_price_id: null,
    is_source_linked: true,
    designation: "Coude 90° inox DN 50",
    quantity: 20,
    unit: "u",
    price_unit: "u",
    unit_price_ht_cents: 1150,
    tax_rate_bp: 2000,
    position: 0,
    line_kind: "article",
    price_per: 1,
    imputation: "project",
    overhead_category: null,
    material_request_line_id: null,
    material_request_lines: null,
    ...partial,
  };
}

function order(partial: Item = {}) {
  return {
    id: ORDER_ID,
    tenant_id: ORDER_TENANT_ID,
    reference: "C-2026-0042",
    order_date: "2026-11-12",
    expected_delivery_date: null,
    notes: null,
    supplier_id: SUPPLIER_ID,
    delivery_site_id: SITE_ID,
    status: "draft",
    source_estimate_version_id: "e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0",
    edit_revision: 3,
    project_id: null,
    delivery_mode: null,
    estimate_projects: null,
    purchase_order_items: [estimateItem()],
    ...partial,
  };
}

/** A draft made from a request: the screws quoted 3,42 € the hundred, delivered at the counter. */
const FROM_REQUEST = order({
  delivery_site_id: null,
  source_estimate_version_id: null,
  project_id: PROJECT_ID,
  delivery_mode: "counter",
  estimate_projects: { name: "Résidence des Tilleuls", site_address: null },
  purchase_order_items: [
    estimateItem({
      reference: null,
      source_estimate_item_id: null,
      is_source_linked: false,
      designation: "Vis tête hexagonale M10",
      quantity: 125,
      unit_price_ht_cents: 342,
      price_per: 100,
      material_request_line_id: LINE_ID,
      material_request_lines: { position: 2, request_id: REQUEST_ID, material_requests: { project_id: PROJECT_ID, requested_on: "2026-11-12" } },
    }),
  ],
});

let saved: unknown[] = [];

function mockSave() {
  saved = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== `/api/purchase-orders/${ORDER_ID}` || init?.method !== "PUT") throw new Error(`Appel inattendu : ${String(input)}`);
      saved.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }),
  );
}

async function openEditor(stored: Item) {
  rows.order = stored;
  mockSave();
  const user = userEvent.setup();
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ConfirmProvider>
        <EditOrderPage />
      </ConfirmProvider>
    </SWRConfig>,
  );
  await screen.findByRole("form", { name: "Modifier le bon de commande C-2026-0042" });
  return user;
}

function totalHt(): string {
  const label = screen.getAllByText("Total HT").find((element) => element.tagName === "SPAN") as HTMLElement;
  return (label.parentElement?.lastElementChild?.textContent ?? "").replace(/\s/g, " ");
}

describe("purchase order editor", () => {
  beforeEach(() => push.mockReset());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("saves once until the edit receipt arrives and navigation completes", async () => {
    const user = await openEditor(order());
    const receipt = Promise.withResolvers<{ success: boolean }>();
    const put = vi.fn(async () => ({ ok: true, status: 200, json: () => receipt.promise }));
    vi.stubGlobal("fetch", put);
    const save = screen.getByRole("button", { name: "Enregistrer" });
    await user.click(save);
    expect(save).toBeDisabled();
    expect(screen.getByLabelText("Quantité, ligne 1")).toBeDisabled();
    fireEvent.submit(screen.getByRole("form"));
    await act(async () => receipt.resolve({ success: true }));
    expect(push).toHaveBeenCalledWith(`/dashboard/orders/${ORDER_ID}`);
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull();
    expect(screen.getByRole("link", { name: "Ouvrir le bon de commande" })).toHaveAttribute("href", `/dashboard/orders/${ORDER_ID}`);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("preserves edits on a connection loss and respects a conflict in the second tab on retry", async () => {
    const user = await openEditor(order());
    const put = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "Conflit" }) });
    vi.stubGlobal("fetch", put);
    const quantity = screen.getByLabelText("Quantité, ligne 1");
    fireEvent.change(quantity, { target: { value: "25" } });
    const save = screen.getByRole("button", { name: "Enregistrer" });
    await user.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent(/peut-être eu lieu.*vérifiez avant de recommencer/i);
    expect(save).toBeEnabled();
    await user.click(save);
    expect(screen.getByText("Cette commande a changé depuis votre ouverture.")).toBeVisible();
    expect(save).toBeDisabled();
    expect(save).not.toHaveAttribute("aria-busy");
    expect(quantity).toHaveValue("25");
    expect(put).toHaveBeenCalledTimes(2);
    expect(push).not.toHaveBeenCalled();
  });

  it("keeps a request line as quoted, adds a port and a remise, and saves without a site (1, 2, 3, 4)", async () => {
    const user = await openEditor(FROM_REQUEST);

    // Delivered at the counter: no site to choose.
    expect(screen.getByText("Retrait au comptoir")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Chantier de livraison" })).not.toBeInTheDocument();
    // The screws keep the retained quote's price for 100; 125 × 3,42 € ÷ 100 = 4,275 €, half away from zero.
    expect(screen.queryByRole("textbox", { name: "Prix unitaire HT, ligne 1" })).not.toBeInTheDocument();
    const screws = screen.getByRole("textbox", { name: "Désignation, ligne 1" }).closest("tr") as HTMLElement;
    expect(within(screws).getByText(`${euros(342)} les 100`)).toBeVisible();
    expect(within(screws).getByText(euros(428))).toBeVisible();
    expect(within(screws).getByRole("link", { name: "Demande du 12/11, ligne 2" })).toHaveAttribute(
      "href",
      `/dashboard/affaires/${PROJECT_ID}/demandes-materiel/${REQUEST_ID}`,
    );
    expect(totalHt()).toBe(euros(428));

    await user.click(screen.getByRole("button", { name: "+ Ajouter un port" }));
    const shipping = screen.getByRole("textbox", { name: "Désignation, ligne 2" }).closest("tr") as HTMLElement;
    expect(within(shipping).getByText("Port")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Désignation, ligne 2" })).toHaveValue("Frais de port");
    // An amount, not an article: no quantity, no unit to type.
    expect(screen.queryByRole("textbox", { name: "Quantité, ligne 2" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Unité, ligne 2" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Montant HT, ligne 2" }), "15");
    expect(totalHt()).toBe(euros(1928));

    await user.click(screen.getByRole("button", { name: "+ Ajouter une remise" }));
    expect(screen.getByRole("textbox", { name: "Désignation, ligne 3" })).toHaveValue("Remise");
    await user.type(screen.getByRole("textbox", { name: "Montant HT, ligne 3" }), "2,50");
    const discount = screen.getByRole("textbox", { name: "Désignation, ligne 3" }).closest("tr") as HTMLElement;
    expect(within(discount).getByText(euros(-250))).toBeVisible();
    expect(totalHt()).toBe(euros(1678));

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/dashboard/orders/${ORDER_ID}`));
    expect(saved).toEqual([
      {
        expectedRevision: 3,
        supplierId: SUPPLIER_ID,
        expectedDeliveryDate: null,
        notes: null,
        items: [
          { id: ITEM_ID, productId: null, reference: null, designation: "Vis tête hexagonale M10", quantity: 125, unit: "u", taxRateBp: 2000, unitPriceCents: 342 },
          { productId: null, reference: null, designation: "Frais de port", quantity: 1, unit: "forfait", taxRateBp: 2000, unitPriceCents: 1500, lineKind: "shipping" },
          { productId: null, reference: null, designation: "Remise", quantity: 1, unit: "forfait", taxRateBp: 2000, unitPriceCents: 250, lineKind: "discount" },
        ],
      },
    ]);
  });

  it("edits a manual delivery without reassigning the order or locking its supplier", async () => {
    const user = await openEditor({
      ...FROM_REQUEST, delivery_mode: null,
      manual_delivery: { address: "5 rue du Parc", contactName: "Marie", contactPhone: "0100000000" },
      purchase_order_items: [estimateItem({ is_source_linked: false, source_estimate_item_id: null })],
    });
    expect(screen.getByLabelText("Fournisseur")).toBeEnabled();
    expect(screen.getByLabelText("Adresse de livraison")).toHaveValue("5 rue du Parc");
    await user.click(screen.getByRole("button", { name: "Retrait comptoir" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ manualDelivery: { address: "Retrait comptoir", contactName: "", contactPhone: "" } });
    expect(saved[0]).not.toHaveProperty("projectId");
    expect(saved[0]).not.toHaveProperty("deliverySiteId");
  });

  it("saves a draft made from a request that named no delivery place, without asking for a site (review)", async () => {
    const user = await openEditor({ ...FROM_REQUEST, delivery_mode: null });

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/dashboard/orders/${ORDER_ID}`));
    expect(screen.queryByText("Sélectionnez un fournisseur et un chantier.")).not.toBeInTheDocument();
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("deliverySiteId");
  });

  it("confirms a common VAT rate on a mixed order before changing only editable rates", async () => {
    const user = await openEditor({
      ...FROM_REQUEST,
      purchase_order_items: [
        ...FROM_REQUEST.purchase_order_items,
        estimateItem({
          id: "ecececec-ecec-4ece-8ece-ecececececec",
          position: 2,
          designation: "Port réparti",
          quantity: 1,
          unit: "forfait",
          price_unit: "forfait",
          unit_price_ht_cents: 1500,
          line_kind: "shipping",
          checkout_group_id: "cececece-cece-4cec-8cec-cececececece",
        }),
      ],
    });
    const lineRate = screen.getByRole("textbox", { name: "Taux de TVA (%), ligne 1" });
    const save = screen.getByRole("button", { name: "Enregistrer" });
    await user.clear(lineRate);
    await user.type(lineRate, "100,01");
    expect(lineRate).toHaveAttribute("aria-invalid", "true");
    expect(save).toBeDisabled();

    await user.clear(lineRate);
    await user.type(lineRate, "10");
    const commonRate = screen.getByRole("textbox", { name: "Taux de TVA à appliquer (%)" });
    await user.type(commonRate, "5,5");
    await user.click(screen.getByRole("button", { name: "Appliquer aux lignes modifiables" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Remplacer les taux de TVA saisis ?" });
    expect(dialog).toHaveAccessibleDescription(/Les lignes modifiables passeront à 5,5 %/);
    expect(lineRate).toHaveValue("10");
    await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(lineRate).toHaveValue("10");

    await user.click(commonRate);
    await user.keyboard("{Enter}");
    const confirmation = await screen.findByRole("alertdialog", { name: "Remplacer les taux de TVA saisis ?" });
    expect(lineRate).toHaveValue("10");
    await user.click(within(confirmation).getByRole("button", { name: "Remplacer les taux" }));
    expect(lineRate).toHaveValue("5,5");
    expect(screen.queryByRole("textbox", { name: "Taux de TVA (%), ligne 2" })).not.toBeInTheDocument();
    expect(screen.getByText("20 %")).toBeVisible();
    expect(screen.getByText(euros(2252))).toBeVisible();

    await user.click(save);
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/dashboard/orders/${ORDER_ID}`));
    expect(saved).toEqual([expect.objectContaining({
      items: [expect.objectContaining({ taxRateBp: 550 }), expect.objectContaining({ taxRateBp: 2000 })],
    })]);
  });

  it("refuses a port without its amount and shows the reason once beside the save button (3)", async () => {
    const user = await openEditor(FROM_REQUEST);

    await user.click(screen.getByRole("button", { name: "+ Ajouter un port" }));
    const save = screen.getByRole("button", { name: "Enregistrer" });
    const message = "Ligne 2 : renseignez le montant HT.";
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription(message);
    expect(screen.getByText(message).closest("[aria-live]")).not.toBeNull();
    expect(screen.getByText("renseignez le montant HT.")).toHaveClass("sr-only");
    expect(screen.getByRole("textbox", { name: "Montant HT, ligne 2" })).toHaveAccessibleDescription("renseignez le montant HT.");
    expect(saved).toEqual([]);
  });

  it("edits an existing order from an estimate as before: a site, no port, the same payload (5)", async () => {
    const user = await openEditor(order());

    expect(screen.getByRole("combobox", { name: "Chantier de livraison" })).toHaveValue(SITE_ID);
    expect(screen.queryByRole("button", { name: "+ Ajouter un port" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Ajouter une remise" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Prix unitaire HT, ligne 1" })).toHaveValue("11,50");
    expect(screen.queryByText(/Demande du|Affaire|Frais généraux|Retrait au comptoir/)).not.toBeInTheDocument();

    await user.clear(screen.getByRole("textbox", { name: "Quantité, ligne 1" }));
    await user.type(screen.getByRole("textbox", { name: "Quantité, ligne 1" }), "21");
    expect(totalHt()).toBe(euros(24150));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/dashboard/orders/${ORDER_ID}`));
    expect(saved).toEqual([
      {
        expectedRevision: 3,
        supplierId: SUPPLIER_ID,
        deliverySiteId: SITE_ID,
        expectedDeliveryDate: null,
        notes: null,
        items: [
          { id: ITEM_ID, productId: null, reference: "CD-50", designation: "Coude 90° inox DN 50", quantity: 21, unit: "u", taxRateBp: 2000, unitPriceCents: 1150 },
        ],
      },
    ]);
  });

  it("shows and keeps the order's own site once archived (7)", async () => {
    const archivedId = "c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0";
    const user = await openEditor(order({
      delivery_site_id: archivedId,
      delivery_sites: {
        id: archivedId, name: "Chantier Les Bleuets", project_code: "BL-03", address: "3 rue des Bleuets",
        postal_code: "38000", city: "Grenoble", contact_name: null, contact_phone: null, is_active: false,
      },
    }));

    const sites = screen.getByRole("combobox", { name: "Chantier de livraison" });
    expect(sites).toHaveValue(archivedId);
    expect(within(sites).getByRole("option", { name: "BL-03 - Chantier Les Bleuets (archivé)" })).toBeInTheDocument();
    expect(screen.getByText("3 rue des Bleuets")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/dashboard/orders/${ORDER_ID}`));
    expect(saved).toEqual([expect.objectContaining({ deliverySiteId: archivedId })]);
  });

  it("offers the suppliers and sites of the order's company only (6)", async () => {
    // A manual draft: its supplier can change.
    await openEditor(order({
      source_estimate_version_id: null,
      purchase_order_items: [estimateItem({ source_estimate_item_id: null, is_source_linked: false })],
    }));

    const suppliers = screen.getByRole("combobox", { name: "Fournisseur" });
    await waitFor(() => expect(within(suppliers).getByRole("option", { name: "Comptoir Bêta" })).toBeInTheDocument());
    expect(within(suppliers).queryByRole("option", { name: /Négoce d'ailleurs|Fournisseur actif ailleurs/ })).not.toBeInTheDocument();
    const sites = screen.getByRole("combobox", { name: "Chantier de livraison" });
    expect(within(sites).getByRole("option", { name: /Chantier Les Acacias/ })).toBeInTheDocument();
    expect(within(sites).queryByRole("option", { name: /Chantier d'ailleurs/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Lou Autre|lou@ailleurs\.example/)).not.toBeInTheDocument();
    // The order's company, not the active one.
    expect(filters.suppliers).toEqual([["tenant_id", ORDER_TENANT_ID], ["is_active", true]]);
    expect(filters.delivery_sites).toEqual([["tenant_id", ORDER_TENANT_ID], ["is_active", true]]);
  });
});
