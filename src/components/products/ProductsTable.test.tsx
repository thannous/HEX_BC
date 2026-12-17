import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductsTable } from "@/components/products/ProductsTable";
import type { ProductColumnId } from "@/components/products/product-columns";
import type { ProductView } from "@/components/products/product-view";

/**
 * Failure modes guarded here (TI-690, catalogue table):
 *  1. a draft looks like any other article: the operator cannot tell what is still to review;
 *  2. a draft cannot be validated from its row, or the action reports another article;
 *  3. a validated article is shown as a draft, or offers a validation that means nothing for it;
 *  4. the validation can be sent twice while the first request is still running;
 *  5. the supply type an article is classified under is not shown;
 *  6. a draft created from a material request (delivery 3) looks like any other draft, so the article
 *     the office just added from a technician's line is not found to review; or a validated article
 *     still reads as new;
 *  7. an empty base offers only the official template: an office that already keeps a costing workbook does not find
 *     where to import it, or its entry hides the actions that start from nothing.
 */

function buildProduct(overrides: Partial<ProductView>): ProductView {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    created_at: "2026-11-10T08:00:00.000Z",
    updated_at: "2026-11-10T08:00:00.000Z",
    reference: "TE-RED-54",
    designation: "Té réduit inox serti 54-28",
    product_type: "Té réduit",
    material: "Inox 304L",
    grade: null,
    dimensions: null,
    standard: null,
    unit: "u",
    unit_price_cents: 0,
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
    ...overrides,
  };
}

const DRAFT = buildProduct({
  id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  designation: "Collier isophonique M8",
  reference: "COL-M8",
  catalogue_status: "draft",
  reliability_score: 7,
});

const VALIDATED = buildProduct({
  id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  designation: "Tube inox 304L DN50",
  reference: "TUB-DN50",
  supply_type_id: "22222222-2222-4222-8222-222222222222",
  _supplyTypeName: "Tuyauterie inox",
});

function renderTable(updatingStatusId: string | null = null, products: ProductView[] = [DRAFT, VALIDATED],
  density: "comfortable" | "compact" = "comfortable") {
  const onValidate = vi.fn();
  const onEdit = vi.fn();
  render(
    <ProductsTable
      products={products}
      isInitialLoading={false}
      isCatalogueEmpty={false}
      totalItems={products.length}
      updatingStatusId={updatingStatusId}
      onTemplateImport={vi.fn()}
      density={density}
      onEdit={onEdit}
      onReviewPrice={vi.fn()}
      onToggleArchive={vi.fn()}
      onValidate={onValidate}
    />,
  );
  return { onValidate, onEdit };
}

function rowOf(product: ProductView) {
  const row = screen.getByText(product.designation).closest("tr");
  if (!row) throw new Error(`No row for ${product.designation}`);
  return within(row);
}

async function openActions(user: ReturnType<typeof userEvent.setup>, product: ProductView) {
  await user.click(screen.getByRole("button", { name: `Actions pour ${product.designation}` }));
  return within(await screen.findByRole("menu"));
}

describe("ProductsTable, drafts", () => {
  afterEach(cleanup);

  it.each(["comfortable", "compact"] as const)("édite par désignation ou référence, y compris sur mobile (%s)", async (density) => {
    const user = userEvent.setup();
    const { onEdit, onValidate } = renderTable(null, [DRAFT, VALIDATED], density);
    await user.click(rowOf(VALIDATED).getByRole("button", { name: `Modifier ${VALIDATED.designation}` }));
    const references = rowOf(DRAFT).getAllByRole("button", { name: `Modifier ${DRAFT.reference}` });
    expect(references).toHaveLength(2);
    for (const reference of references) await user.click(reference);
    expect(onEdit.mock.calls).toEqual([[VALIDATED], [DRAFT], [DRAFT]]);
    expect(onValidate).not.toHaveBeenCalled();
  });

  it("désactive l’édition en cours de traitement et laisse le libellé sans référence inerte", () => {
    renderTable(DRAFT.id, [DRAFT, { ...VALIDATED, reference: null }]);
    expect(rowOf(DRAFT).getByRole("button", { name: `Modifier ${DRAFT.designation}` })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Sans référence/ })).not.toBeInTheDocument();
  });

  it("marks a draft and offers to validate it from its row", async () => {
    const user = userEvent.setup({ delay: null });
    const { onValidate } = renderTable();

    expect(rowOf(DRAFT).getByText("Brouillon")).toBeInTheDocument();

    const menu = await openActions(user, DRAFT);
    await user.click(menu.getByRole("menuitem", { name: "Valider" }));

    expect(onValidate).toHaveBeenCalledTimes(1);
    expect(onValidate).toHaveBeenCalledWith(DRAFT);
  });

  it("shows a validated article without the draft mark or the validation action", async () => {
    const user = userEvent.setup({ delay: null });
    renderTable();

    expect(rowOf(VALIDATED).queryByText("Brouillon")).not.toBeInTheDocument();
    // The family (the supply type) opens the line of characteristics; a draft without one shows none.
    expect(rowOf(VALIDATED).getByText(/^Tuyauterie inox( ·|$)/)).toBeInTheDocument();
    expect(rowOf(DRAFT).queryByText(/Tuyauterie inox/)).not.toBeInTheDocument();

    const menu = await openActions(user, VALIDATED);
    // The menu is the article's own: its other actions are there, the validation is not.
    expect(menu.getByRole("menuitem", { name: "Modifier" })).toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Valider" })).not.toBeInTheDocument();
  });

  it("adds a tariff to the article straight from its row, on the prices page with the form open", async () => {
    const user = userEvent.setup({ delay: null });
    renderTable();

    const menu = await openActions(user, VALIDATED);
    expect(menu.getByRole("menuitem", { name: "Ajouter un tarif" })).toHaveAttribute(
      "href",
      `/dashboard/prices?product_id=${VALIDATED.id}&new_tariff=1`,
    );
    expect(menu.getByRole("menuitem", { name: "Voir les tarifs" })).toHaveAttribute(
      "href",
      `/dashboard/prices?product_id=${VALIDATED.id}`,
    );
  });

  it("does not send a second validation while the row is updating", async () => {
    const user = userEvent.setup({ delay: null });
    const { onValidate } = renderTable(DRAFT.id);

    const menu = await openActions(user, DRAFT);
    const validate = menu.getByRole("menuitem", { name: "Valider" });
    expect(validate).toHaveAttribute("aria-disabled", "true");
    await user.click(validate);

    expect(onValidate).not.toHaveBeenCalled();
  });

  it("marks a draft created from a material request as new, beside its draft mark, until it is validated (6)", () => {
    const fromRequest = buildProduct({
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      designation: "Goujon d’ancrage M10",
      reference: null,
      catalogue_status: "draft",
      created_from_material_request: true,
    });
    const validatedFromRequest = buildProduct({
      id: "99999999-9999-4999-8999-999999999999",
      designation: "Cheville métal M8",
      created_from_material_request: true,
    });
    renderTable(null, [fromRequest, DRAFT, validatedFromRequest]);

    expect(rowOf(fromRequest).getByText("Brouillon")).toBeInTheDocument();
    expect(rowOf(fromRequest).getByText("Nouveau")).toBeInTheDocument();
    expect(rowOf(DRAFT).queryByText("Nouveau")).not.toBeInTheDocument();
    expect(rowOf(validatedFromRequest).queryByText("Nouveau")).not.toBeInTheDocument();
  });
});

describe("ProductsTable, optional columns", () => {
  afterEach(cleanup);

  const PRICED = buildProduct({
    id: "12121212-1212-4212-8212-121212121212",
    designation: "Coude 90° inox 304L DN50",
    reference: "COU-90-DN50",
    product_type: "Coude 90°",
    material: "Inox",
    grade: "304L",
    dimensions: "DN50",
    standard: "EN 10253-4",
    unit: "u",
    unit_price_cents: 1890,
    updated_at: "2026-12-01T23:30:00.000Z",
    supply_type_id: "22222222-2222-4222-8222-222222222222",
    _supplyTypeName: "Tuyauterie inox",
    _supplierPriceCount: 3,
    _bestSupplierPriceCents: 1720,
    _bestSupplierName: "Fournisseur Alpha",
    _bestSupplierPriceUpdatedAt: "2026-11-30T23:30:00.000Z",
  });
  const ARCHIVED_DRAFT = buildProduct({
    id: "34343434-3434-4434-8434-343434343434",
    designation: "Bride plate DN80",
    reference: "BRI-DN80",
    product_type: null,
    material: null,
    unit: null,
    is_active: false,
    _status: "archived",
    catalogue_status: "draft",
    updated_at: null,
  });

  function renderWith(visible: ReadonlySet<ProductColumnId>) {
    render(
      <ProductsTable
        products={[PRICED, ARCHIVED_DRAFT]}
        isInitialLoading={false}
        isCatalogueEmpty={false}
        totalItems={2}
        updatingStatusId={null}
        onTemplateImport={vi.fn()}
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
        visibleColumns={visible}
      />,
    );
  }

  function cellOf(product: ProductView, header: string) {
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    const index = headers.indexOf(header);
    if (index < 0) throw new Error(`No column ${header}`);
    const row = screen.getByText(product.designation).closest("tr")!;
    return within(row.querySelectorAll("td")[index] as HTMLElement);
  }

  it("shows the article and its reference price when no choice is given", () => {
    renderTable();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Référence", "Désignation", "Caractéristiques", "Prix de référence", "État du prix", "Actions",
    ]);
  });

  it("leaves fields with their own column out of the summary", () => {
    renderWith(new Set(["characteristics", "material", "family", "standard"]));
    const summary = cellOf(PRICED, "Caractéristiques");
    expect(summary.getByText("304L")).toBeInTheDocument();
    expect(summary.getByText("Coude 90° · DN50")).toBeInTheDocument();
    expect(summary.queryByText(/inox|10253/i)).not.toBeInTheDocument();
    expect(cellOf(PRICED, "Famille").getByText("Tuyauterie inox")).toBeInTheDocument();
  });

  it("does not describe a complete product as missing data when every field has its own column", () => {
    renderWith(new Set(["characteristics", "material", "grade", "family", "type", "dimensions", "standard"]));
    expect(cellOf(PRICED, "Caractéristiques").getByText("Aucune autre caractéristique")).toHaveClass("sr-only");
  });

  it("keeps the validation action when the draft badge moves to its own column", async () => {
    const user = userEvent.setup({ delay: null });
    renderWith(new Set(["validation"]));
    expect(rowOf(ARCHIVED_DRAFT).getByText("Brouillon")).toBeInTheDocument();
    expect(rowOf(ARCHIVED_DRAFT).getByText("Archivé")).toBeInTheDocument();
    const menu = await openActions(user, ARCHIVED_DRAFT);
    expect(menu.getByRole("menuitem", { name: "Valider" })).toBeEnabled();
  });

  it("shows each characteristic, the reference price, validation, status and last update", () => {
    renderWith(new Set<ProductColumnId>([
      "family", "type", "material", "grade", "dimensions", "standard", "unit", "price",
      "validation", "status", "updatedAt",
    ]));
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Référence", "Désignation", "Famille", "Type", "Matière", "Nuance", "Dimensions", "Norme", "Unité",
      "Prix de référence", "Validation", "Statut", "Dernière mise à jour", "Actions",
    ]);

    expect(cellOf(PRICED, "Référence").getByText("COU-90-DN50")).toBeInTheDocument();
    expect(cellOf(PRICED, "Famille").getByText("Tuyauterie inox")).toBeInTheDocument();
    expect(cellOf(PRICED, "Type").getByText("Coude 90°")).toBeInTheDocument();
    expect(cellOf(PRICED, "Matière").getByText("Inox")).toBeInTheDocument();
    expect(cellOf(PRICED, "Nuance").getByText("304L")).toBeInTheDocument();
    expect(cellOf(PRICED, "Dimensions").getByText("DN50")).toBeInTheDocument();
    expect(cellOf(PRICED, "Norme").getByText("EN 10253-4")).toBeInTheDocument();
    expect(cellOf(PRICED, "Unité").getByText("u")).toBeInTheDocument();
    expect(cellOf(PRICED, "Prix de référence").getByText(/^18,90\s€/)).toBeInTheDocument();
    expect(cellOf(PRICED, "Prix de référence").getByRole("button", { name: `Examiner le prix de ${PRICED.designation}` }))
      .toBeInTheDocument();
    // No supplier tariff on this page: they live on the tarifs page.
    expect(screen.queryByText(/17,20\s€/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fournisseur Alpha/)).not.toBeInTheDocument();
    expect(cellOf(PRICED, "Validation").getByText("Validé")).toBeInTheDocument();
    expect(cellOf(PRICED, "Statut").getByText("Actif")).toBeInTheDocument();
    expect(cellOf(PRICED, "Dernière mise à jour").getByText("02/12/2026")).toBeInTheDocument();

    expect(cellOf(ARCHIVED_DRAFT, "Matière").getByText("Non renseigné")).toBeInTheDocument();
    expect(cellOf(ARCHIVED_DRAFT, "Prix de référence").getByText("Prix manquant")).toBeInTheDocument();
    expect(screen.queryByText("Aucun tarif")).not.toBeInTheDocument();
    expect(cellOf(ARCHIVED_DRAFT, "Validation").getByText("Brouillon")).toBeInTheDocument();
    expect(cellOf(ARCHIVED_DRAFT, "Statut").getByText("Archivé")).toBeInTheDocument();
    expect(cellOf(ARCHIVED_DRAFT, "Désignation").queryByText(/Brouillon|Archivé/)).not.toBeInTheDocument();
  });

  it("says « Prix retenu » for an article with a reference price and « Sans prix » otherwise, whatever its tariffs", () => {
    // A priced article whose best tariff is stale, an unpriced one with a fresh tariff, and a validated 0 €.
    const stalePriced = { ...PRICED, _priceStatus: "stale" as const };
    const freshUnpriced = { ...ARCHIVED_DRAFT, unit_price_cents: 0, _priceStatus: "fresh" as const };
    const validatedZero = buildProduct({
      id: "56565656-5656-4656-8656-565656565656",
      designation: "Joint fourni par le client",
      unit_price_cents: 0,
      reference_price_validation_id: "78787878-7878-4878-8878-787878787878",
    });
    render(
      <ProductsTable
        products={[stalePriced, freshUnpriced, validatedZero]}
        isInitialLoading={false}
        isCatalogueEmpty={false}
        totalItems={3}
        updatingStatusId={null}
        onTemplateImport={vi.fn()}
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
      />,
    );
    expect(cellOf(stalePriced, "État du prix").getByText("Prix retenu")).toBeInTheDocument();
    expect(cellOf(freshUnpriced, "État du prix").getByText("Sans prix")).toBeInTheDocument();
    expect(cellOf(validatedZero, "État du prix").getByText("Prix retenu")).toBeInTheDocument();
    expect(screen.queryByText(/À jour|À surveiller|À revalider/)).not.toBeInTheDocument();
  });

  it("counts the suppliers of each article in the optional Fournisseurs column, linked to its tariffs", () => {
    render(
      <ProductsTable
        products={[{ ...PRICED, _supplierCount: 3 }, { ...ARCHIVED_DRAFT, _supplierCount: 0 }]}
        isInitialLoading={false}
        isCatalogueEmpty={false}
        totalItems={2}
        updatingStatusId={null}
        onTemplateImport={vi.fn()}
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
        visibleColumns={new Set<ProductColumnId>(["suppliers"])}
      />,
    );
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Référence", "Désignation", "Fournisseurs", "Actions",
    ]);
    const link = cellOf(PRICED, "Fournisseurs").getByRole("link", { name: `3 fournisseurs pour ${PRICED.designation}` });
    expect(link).toHaveTextContent(/^3$/);
    expect(link).toHaveAttribute("href", `/dashboard/prices?product_id=${PRICED.id}`);
    expect(cellOf(ARCHIVED_DRAFT, "Fournisseurs").queryByRole("link")).not.toBeInTheDocument();
    expect(cellOf(ARCHIVED_DRAFT, "Fournisseurs").getByText("—")).toBeInTheDocument();
    expect(cellOf(ARCHIVED_DRAFT, "Fournisseurs").getByText("Aucun fournisseur")).toBeInTheDocument();
  });

  it("lets the table scroll sideways inside its own region", () => {
    renderWith(new Set<ProductColumnId>(["material", "grade", "dimensions", "unit", "updatedAt"]));
    const region = screen.getByRole("region", { name: "Produits" });
    expect(region).toHaveClass("overflow-x-auto");
    expect(region).toHaveAttribute("tabindex", "0");
  });

  /*
   * The owner could not scroll the list sideways (2026-12-09): the default columns overflowed a 1280 px screen
   * (compact cells sized the columns to their longest text) and the sideways scrollbar sat under the last of up to
   * 100 rows. The default columns now share the width (fixed layout, bounded narrow columns), and from md the region
   * is bounded by the screen with its header row stuck on top, so its sideways scrollbar stays on screen.
   */
  it("fits the default columns in the width: a fixed layout with bounded narrow columns", () => {
    renderTable();
    const table = screen.getByRole("table");
    expect(table).toHaveClass("table-fixed");
    expect(table).not.toHaveClass("md:table-auto");
    const header = (name: string) => screen.getByRole("columnheader", { name });
    expect(header("Prix de référence").className).toMatch(/\bmd:w-/);
    expect(header("État du prix").className).toMatch(/\bsm:w-/);
    expect(header("Actions").className).toMatch(/\bw-/);
  });

  it.each([
    ["default columns", undefined],
    ["chosen columns", new Set<ProductColumnId>(["material", "grade", "dimensions", "unit", "updatedAt"])],
  ])("keeps the sideways scrollbar on screen with %s: a region bounded by the screen, its header row stuck on top", (_label, visible) => {
    if (visible) renderWith(visible);
    else renderTable();
    const region = screen.getByRole("region", { name: "Produits" });
    expect(region).toHaveClass("overflow-x-auto", "md:overflow-y-auto");
    expect(region.className).toMatch(/md:max-h-\[calc\(100dvh-/);
    expect(region.querySelector("thead")).toHaveClass("sticky", "top-0");
  });
});

describe("ProductsTable, empty base", () => {
  afterEach(cleanup);

  it("offers the costing workbook import beside the ways to start from nothing (7)", () => {
    render(
      <ProductsTable
        products={[]}
        isInitialLoading={false}
        isCatalogueEmpty
        totalItems={0}
        updatingStatusId={null}
        onTemplateImport={vi.fn()}
        workbookImportHref="/dashboard/products/import-workbook"
        onEdit={vi.fn()}
        onReviewPrice={vi.fn()}
        onToggleArchive={vi.fn()}
        onValidate={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Construisez votre première base articles" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter un produit" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Télécharger le modèle vide" }))
      .toHaveAttribute("href", "/api/catalogue/mergeone-workbook?scope=template");
    expect(screen.getByRole("button", { name: "Importer le modèle" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "J’ai déjà un classeur de chiffrage" }))
      .toHaveAttribute("href", "/dashboard/products/import-workbook");
  });
});
