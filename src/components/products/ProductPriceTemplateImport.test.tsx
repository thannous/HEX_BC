import { cleanup,render,screen,within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const mocks = vi.hoisted(() => ({
  parseWorkbook: vi.fn(),
  onImported: vi.fn(),
}));

vi.mock("@/lib/catalogue/product-price-template", () => ({
  parseProductPriceTemplateWorkbook: mocks.parseWorkbook,
}));

import { ProductPriceTemplateImport } from "./ProductPriceTemplateImport";

type ParsedResult = {
  version: string | null;
  products: Array<{
    reference: string;
    designation: string;
    family: string | null;
    product_type: string | null;
    material: string | null;
    grade: string | null;
    dimensions: string | null;
    standard: string | null;
    unit: string;
    unit_price_cents: number;
    is_active: true;
  }>;
  prices: Array<{
    product_reference: string;
    supplier_name: string;
    supplier_sku: string | null;
    unit_price_cents: number;
    unit: string;
    currency: string;
    valid_from: string;
    min_quantity: number;
    source_url: string | null;
    comment: string | null;
  }>;
  issues: Array<{
    sheet: string;
    row: number;
    column: string | null;
    code: string;
    message: string;
    blocking: boolean;
  }>;
  hasBlockingIssues: boolean;
};

function buildResult(overrides: Partial<ParsedResult> = {}): ParsedResult {
  return {
    version: "1.0",
    products: [
      {
        reference: "TUBE-001",
        designation: "Tube inox 15 mm",
        family: "Tuyauterie",
        product_type: "Tube",
        material: "Inox",
        grade: "316L",
        dimensions: "15 mm",
        standard: "EN 10217",
        unit: "ml",
        unit_price_cents: 1250,
        is_active: true,
      },
    ],
    prices: [
      {
        product_reference: "TUBE-001",
        supplier_name: "CEDEO",
        supplier_sku: "CED-15",
        unit_price_cents: 1190,
        unit: "ml",
        currency: "EUR",
        valid_from: "2026-07-10",
        min_quantity: 1,
        source_url: "https://example.com/tube",
        comment: null,
      },
    ],
    issues: [],
    hasBlockingIssues: false,
    ...overrides,
  };
}

function xlsxFile(name = "catalogue.xlsx") {
  const file = new File(["workbook"], name, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  Object.defineProperty(file, "arrayBuffer", {
    value: vi.fn().mockResolvedValue(new ArrayBuffer(8)),
  });
  return file;
}

describe("ProductPriceTemplateImport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.parseWorkbook.mockResolvedValue(buildResult());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          data: {
            created_products: 1,
            updated_products: 0,
            created_prices: 1,
            skipped_prices: 0,
          },
        }),
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("affiche la feuille, la ligne et le message puis bloque les erreurs bloquantes", async () => {
    const user = userEvent.setup();
    mocks.parseWorkbook.mockResolvedValue(
      buildResult({
        issues: [
          {
            sheet: "Produits",
            row: 4,
            column: "reference",
            code: "DUPLICATE_REFERENCE",
            message: "La référence TUBE-001 est présente deux fois.",
            blocking: true,
          },
        ],
        hasBlockingIssues: true,
      })
    );

    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());

    const issuesTable = await screen.findByRole("table", { name: "Anomalies détectées" });
    expect(within(issuesTable).getByText("Produits")).toBeInTheDocument();
    expect(within(issuesTable).getByText("4")).toBeInTheDocument();
    expect(within(issuesTable).getByText("La référence TUBE-001 est présente deux fois.")).toBeInTheDocument();
    expect(within(issuesTable).getByText("Bloquante")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeDisabled();
  });

  it("demande une nouvelle comparaison après une exclusion et envoie uniquement les lignes confirmées", async () => {
    const user = userEvent.setup();
    const initial = buildResult();
    const secondPrice = { ...initial.prices[0], supplier_sku: "AUTRE-15" };
    mocks.parseWorkbook.mockResolvedValue({ ...initial, prices: [...initial.prices, secondPrice] });
    const request = vi.mocked(fetch).mockImplementation(async (url, options) => {
      const { prices } = JSON.parse(String(options?.body));
      const data = String(url).endsWith("/preview")
        ? {
          fingerprint: `aperçu-${prices.length}`,
          products: [{ reference: "TUBE-001", designation: "Tube inox 15 mm", kind: "update", changes: [
            { field: "Matière", before: "Acier", after: "Inox" },
          ], price_proposal: null }],
          price_count: prices.length,
          prices: prices.map(() => ({ kind: "create", current_cents: null, message: null })),
        }
        : { created_products: 0, updated_products: 1, created_prices: 1, skipped_prices: 0 };
      return Response.json({ data });
    });

    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());
    await screen.findByText("Acier → Inox");
    await user.click(screen.getByRole("checkbox", { name: "Inclure le tarif 2 pour TUBE-001" }));
    expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Comparer au catalogue" }));
    await screen.findByText("Acier → Inox");
    await user.click(screen.getByRole("button", { name: "Confirmer l'import" }));
    await screen.findByText(/1 ligne\(s\) exclue\(s\)/);

    const [url, options] = request.mock.calls[2];
    expect(url).toBe("/api/catalogue/template-import");
    expect(JSON.parse(String(options?.body))).toEqual({
      products: initial.products,
      prices: initial.prices,
      preview_fingerprint: "aperçu-1",
    });
  });

  it("empêche de contourner la version du classeur en excluant une ligne", async () => {
    const user = userEvent.setup();
    mocks.parseWorkbook.mockResolvedValue(buildResult({
      version: "9.9",
      issues: [{
        sheet: "Mode d'emploi", row: 2, column: null, code: "TEMPLATE_VERSION_INVALID",
        message: "La version du modèle est incompatible.", blocking: true,
      }],
      hasBlockingIssues: true,
    }));
    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());
    const issues = await screen.findByRole("table", { name: "Anomalies détectées" });

    expect(within(issues).getByText("La version du modèle est incompatible.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Exclure les lignes en anomalie" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeDisabled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("relit le même fichier choisi une seconde fois", async () => {
    const user = userEvent.setup();
    const file = xlsxFile();
    mocks.parseWorkbook.mockResolvedValue(buildResult({ products: [], prices: [] }));
    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    const input = screen.getByLabelText("2. Sélectionner le fichier XLSX");

    await user.upload(input, file);
    await screen.findByText("Fichier : catalogue.xlsx");
    await vi.waitFor(() => expect(input).toBeEnabled());
    await user.upload(input, file);

    await vi.waitFor(() => expect(mocks.parseWorkbook).toHaveBeenCalledTimes(2));
  });

  it("revérifie le fichier après la création des familles manquantes ailleurs", async () => {
    const user = userEvent.setup();
    const preview = {
      fingerprint: "aperçu",
      products: [{ reference: "TUBE-001", designation: "Tube inox 15 mm", kind: "create", changes: [], price_proposal: null }],
      price_count: 1,
      prices: [{ kind: "create", current_cents: null, current_unit: null, message: null }],
    };
    const request = vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json(
        { error: { code: "TEMPLATE_REFERENCES_UNRESOLVED", message: "Familles inconnues du catalogue: Tuyauterie" } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({ data: preview }));

    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());
    await screen.findByText("Familles inconnues du catalogue: Tuyauterie");
    expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Revérifier" }));

    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeEnabled());
    expect(screen.queryByText("Familles inconnues du catalogue: Tuyauterie")).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe("/api/catalogue/template-import/preview");
    // The comparison can be run again once it succeeded, after a change made elsewhere.
    expect(screen.getByRole("button", { name: "Revérifier" })).toBeEnabled();
  });
});
