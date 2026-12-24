import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TableViewMenu } from "@/components/data-table/TableViewMenu";
import { PRODUCT_COLUMNS } from "@/components/products/product-columns";
import { ProductsTable } from "@/components/products/ProductsTable";
import type { ProductView } from "@/components/products/product-view";
import { useProductColumns } from "@/components/products/useProductColumns";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";

/**
 * Failure modes guarded here (products table, column chooser):
 *  1. a column chosen in « Affichage » does not show, or is forgotten at the next visit;
 *  2. corrupted or blocked browser storage breaks the page instead of showing the default columns;
 *  6. a choice saved before the reference price columns (v1) hides them, or is read again once replaced;
 *  3. « Rétablir les colonnes par défaut » leaves the former choice stored;
 *  4. Référence or Désignation can be hidden;
 *  5. the choice of one person or company is read in another company.
 */

const PRODUCT: ProductView = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  created_at: "2026-11-10T08:00:00.000Z",
  updated_at: "2026-11-10T08:00:00.000Z",
  reference: "TUB-DN50",
  designation: "Tube inox 304L DN50",
  product_type: "Tube",
  material: "Inox",
  grade: "304L",
  dimensions: "DN50",
  standard: null,
  unit: "ml",
  unit_price_cents: 1250,
  reference_quantity: null,
  reference_transport_mode: null,
  reference_price_validation_id: null,
  is_active: true,
  catalogue_status: "validated",
  supply_type_id: null,
  reliability_score: null,
  _supplyTypeName: null,
  _status: "active",
  _priceStatus: "none",
  _supplierPriceCount: 0,
  _bestSupplierPriceCents: null,
  _bestSupplierName: null,
  _bestSupplierPriceUpdatedAt: null,
  _referencePriceSourceOrderId: null,
  _referencePriceSourceOrderReference: null,
  _referencePriceSourceSupplierName: null,
  _referencePriceSourceDate: null,
};

const UNSCOPED_KEY = "mergeone:products-columns:v2";
const LEGACY_KEY = "mergeone:products-columns:v1";

function Harness() {
  const columns = useProductColumns();
  return (
    <>
      <TableViewMenu density={{ value: "compact", onChange: vi.fn() }} columns={{ definitions: PRODUCT_COLUMNS, state: columns }} />
      <ProductsTable
        products={[PRODUCT]}
        isInitialLoading={false}
        isCatalogueEmpty={false}
        totalItems={1}
        updatingStatusId={null}
        onTemplateImport={vi.fn()}
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
        visibleColumns={columns.visible}
      />
    </>
  );
}

function profile(id: string, tenantId: string): UserProfile {
  return {
    id, full_name: "Camille Martin", phone: null, job_title: null, work_email: null, role: "buyer",
    ui_mode: "expert", tenant_id: tenantId, tenant_role: "engineer",
  };
}

function inCompany(id: string, tenantId: string, children: ReactNode) {
  return <UserProvider initialUserEmail="camille@example.test" initialProfile={profile(id, tenantId)}>{children}</UserProvider>;
}

function headers() {
  return screen.getAllByRole("columnheader").map((header) => header.textContent);
}

async function openChooser(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Affichage" }));
  return within(await screen.findByRole("menu"));
}

describe("products column chooser", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the chosen column and remembers it at the next visit (1)", async () => {
    const user = userEvent.setup({ delay: null });
    const first = render(<Harness />);
    expect(headers()).toEqual(["Référence", "Désignation", "Caractéristiques", "Prix de référence", "Actions"]);

    const menu = await openChooser(user);
    await user.click(menu.getByRole("menuitemcheckbox", { name: "Matière" }));
    await user.click(menu.getByRole("menuitemcheckbox", { name: "Nuance" }));

    expect(headers()).toEqual(["Référence", "Désignation", "Caractéristiques", "Matière", "Nuance", "Prix de référence", "Actions"]);
    const row = within(screen.getByText(PRODUCT.designation).closest("tr")!);
    expect(row.getByText("304L")).toBeInTheDocument();
    expect(row.queryByText("Inox 304L")).not.toBeInTheDocument();
    expect(row.getByText("Tube · DN50")).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem(UNSCOPED_KEY)!)).toEqual({
      columns: ["characteristics", "material", "grade", "price"],
    });

    first.unmount();
    render(<Harness />);
    expect(headers()).toContain("Matière");
    expect(headers()).toContain("Nuance");
  });

  it("keeps Référence and Désignation shown, checked and not toggleable (4)", async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness />);
    const menu = await openChooser(user);
    for (const name of ["Référence", "Désignation"]) {
      const item = menu.getByRole("menuitemcheckbox", { name });
      expect(item).toHaveAttribute("aria-checked", "true");
      expect(item).toHaveAttribute("aria-disabled", "true");
      await user.click(item);
    }
    expect(headers()).toEqual(expect.arrayContaining(["Référence", "Désignation"]));
  });

  it("hides a default column and restores the defaults, forgetting the stored choice (3)", async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness />);
    let menu = await openChooser(user);
    await user.click(menu.getByRole("menuitemcheckbox", { name: /^Caractéristiques/ }));
    expect(headers()).not.toContain("Caractéristiques");
    expect(window.localStorage.getItem(UNSCOPED_KEY)).not.toBeNull();

    await user.keyboard("{Escape}");
    menu = await openChooser(user);
    await user.click(menu.getByRole("menuitem", { name: "Rétablir les colonnes par défaut" }));
    expect(headers()).toEqual(["Référence", "Désignation", "Caractéristiques", "Prix de référence", "Actions"]);
    expect(window.localStorage.getItem(UNSCOPED_KEY)).toBeNull();
  });

  it("shows the default columns when the stored value is corrupted, and ignores unknown ids (2)", () => {
    window.localStorage.setItem(UNSCOPED_KEY, "{oops");
    const corrupted = render(<Harness />);
    expect(headers()).toEqual(["Référence", "Désignation", "Caractéristiques", "Prix de référence", "Actions"]);
    corrupted.unmount();

    window.localStorage.setItem(UNSCOPED_KEY, JSON.stringify({ columns: ["unit", "ghost-column"] }));
    render(<Harness />);
    expect(headers()).toEqual(["Référence", "Désignation", "Unité", "Actions"]);
  });

  it("still works for the visit when browser storage is blocked (2)", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("SecurityError"); });
    const user = userEvent.setup({ delay: null });
    render(<Harness />);
    expect(headers()).toEqual(["Référence", "Désignation", "Caractéristiques", "Prix de référence", "Actions"]);

    const menu = await openChooser(user);
    await user.click(menu.getByRole("menuitemcheckbox", { name: "Unité" }));
    expect(headers()).toContain("Unité");
  });

  it("keeps a choice per person and per company (5)", async () => {
    const user = userEvent.setup({ delay: null });
    const first = render(inCompany("user-1", "tenant-1", <Harness />));
    const menu = await openChooser(user);
    await user.click(menu.getByRole("menuitemcheckbox", { name: "Famille" }));
    expect(window.localStorage.getItem("mergeone:products-columns:v2:user-1:tenant-1")).not.toBeNull();
    expect(window.localStorage.getItem(UNSCOPED_KEY)).toBeNull();
    first.unmount();

    const otherCompany = render(inCompany("user-1", "tenant-2", <Harness />));
    expect(headers()).not.toContain("Famille");
    otherCompany.unmount();

    render(inCompany("user-1", "tenant-1", <Harness />));
    expect(headers()).toContain("Famille");
  });

  it("reads a v1 choice once, keeps its columns and shows the reference price columns again (6)", async () => {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify({ columns: ["material", "referencePrice"] }));
    const user = userEvent.setup({ delay: null });
    render(<Harness />);
    expect(headers()).toEqual(["Référence", "Désignation", "Caractéristiques", "Matière", "Prix de référence", "Actions"]);

    const menu = await openChooser(user);
    await user.click(menu.getByRole("menuitemcheckbox", { name: "Unité" }));
    expect(JSON.parse(window.localStorage.getItem(UNSCOPED_KEY)!)).toEqual({
      columns: ["characteristics", "material", "unit", "price"],
    });
    expect(window.localStorage.getItem(LEGACY_KEY)).toBeNull();
  });
});
