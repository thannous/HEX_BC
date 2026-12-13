import { cleanup,render,screen,within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { LEGACY_ARTICLE_COLUMNS } from "@/lib/catalogue/mergeone-workbook-format";

const mocks = vi.hoisted(() => ({
  parseWorkbook: vi.fn(),
  profile: vi.fn(),
  push: vi.fn(),
  readMergeOne: vi.fn(),
  onImported: vi.fn(),
}));

vi.mock("@/lib/auth/user-context", () => ({ useOptionalUserContext: mocks.profile }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));

import { takeWorkbookFile } from "./costing-workbook/file-handoff";

vi.mock("@/lib/catalogue/product-price-template", () => ({
  parseProductPriceTemplateWorkbook: mocks.parseWorkbook,
}));

// The file is first recognised by its sheets: a « modèle produits et tarifs » (v1 to v3) keeps its own reading.
vi.mock("@/lib/catalogue/mergeone-workbook-read", () => ({
  readMergeOneWorkbook: mocks.readMergeOne,
}));

import { ProductPriceTemplateImport } from "./ProductPriceTemplateImport";

const BATCH_ID = "b0000000-0000-4000-8000-000000000009";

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
    mocks.readMergeOne.mockResolvedValue({ format: "legacy-template" });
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
          unresolved: { suppliers: [], families: [] },
          can_create_suppliers: true,
          can_create_families: false,
        }
        : { created_products: 0, updated_products: 1, created_prices: 1, skipped_prices: 0, batch_id: BATCH_ID };
      return Response.json({ data });
    });

    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    const file = xlsxFile();
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), file);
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
      // The history of imports names the file.
      source_name: file.name,
    });
    // The page is told which import it was: its banner and filter name that batch.
    expect(mocks.onImported).toHaveBeenCalledWith(expect.objectContaining({ batch_id: BATCH_ID, updated_products: 1 }));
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
      unresolved: { suppliers: [], families: [] },
      can_create_suppliers: true,
      can_create_families: false,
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

  it("montre ce qui ne sera pas importé, crée les familles manquantes, revérifie puis compte les lignes non importées", async () => {
    const user = userEvent.setup();
    const initial = buildResult();
    mocks.parseWorkbook.mockResolvedValue({
      ...initial,
      products: [initial.products[0], { ...initial.products[0], reference: "POMPE-1", family: "Pompes" }],
      prices: [initial.prices[0], { ...initial.prices[0], supplier_name: "ARCUS" }],
    });
    const unresolvedPreview = {
      fingerprint: "avant",
      products: [
        { reference: "TUBE-001", designation: "Tube inox 15 mm", kind: "create", changes: [], price_proposal: null },
        { reference: "POMPE-1", designation: "Tube inox 15 mm", kind: "excluded", changes: [], price_proposal: null,
          message: "Famille « Pompes » absente du catalogue : produit non importé." },
      ],
      price_count: 2,
      prices: [
        { kind: "create", current_cents: null, current_unit: null, message: null },
        { kind: "excluded", current_cents: null, current_unit: null,
          message: "Fournisseur « ARCUS » absent du catalogue : tarif non importé." },
      ],
      unresolved: {
        suppliers: [{ name: "ARCUS", product_lines: 0, price_lines: 1 }],
        families: [{ name: "Pompes", product_lines: 1, price_lines: 0 }],
      },
      can_create_suppliers: true,
      can_create_families: true,
    };
    const familiesCreated = {
      ...unresolvedPreview,
      fingerprint: "après",
      products: [unresolvedPreview.products[0], { ...unresolvedPreview.products[1], kind: "create", message: undefined }],
      unresolved: { ...unresolvedPreview.unresolved, families: [] },
    };
    const request = vi.mocked(fetch).mockImplementation(async (url) => {
      if (url === "/api/catalogue/supply-types") return Response.json({ data: { item: { id: "f", code: "pompes", name: "Pompes" } } }, { status: 201 });
      if (url === "/api/catalogue/template-import/preview") {
        const created = request.mock.calls.some(([called]) => called === "/api/catalogue/supply-types");
        return Response.json({ data: created ? familiesCreated : unresolvedPreview });
      }
      return Response.json({ data: {
        created_products: 2, updated_products: 0, created_prices: 1, skipped_prices: 0, excluded_products: 0, excluded_prices: 1,
      } }, { status: 201 });
    });

    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());

    const unresolved = await screen.findByRole("region", { name: "Lignes non importées" });
    expect(within(unresolved).getByText(/1 produit\(s\) et 1 tarif\(s\) ne seront pas importés/)).toBeInTheDocument();
    expect(within(unresolved).getByRole("list", { name: "Familles absentes du catalogue" })).toHaveTextContent("Pompes — 1 produit(s)");
    expect(within(unresolved).getByRole("list", { name: "Fournisseurs absents du catalogue" })).toHaveTextContent("ARCUS — 1 tarif(s)");
    expect(screen.getByText("Fournisseur « ARCUS » absent du catalogue : tarif non importé.")).toBeInTheDocument();
    // Nothing unresolved blocks: the lines are left out, as shown.
    expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeEnabled();

    await user.click(within(unresolved).getByRole("button", { name: "Créer la famille manquante" }));

    await vi.waitFor(() => expect(screen.queryByRole("list", { name: "Familles absentes du catalogue" })).not.toBeInTheDocument());
    const creation = request.mock.calls.find(([url]) => url === "/api/catalogue/supply-types");
    expect(JSON.parse(String(creation?.[1]?.body))).toEqual({ name: "Pompes" });
    expect(screen.getByRole("button", { name: "Créer le fournisseur manquant" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Confirmer l'import" }));
    await screen.findByText(/1 tarif\(s\) non importé\(s\)/);
    const confirmation = request.mock.calls.find(([url]) => url === "/api/catalogue/template-import");
    expect(JSON.parse(String(confirmation?.[1]?.body)).preview_fingerprint).toBe("après");
  });

  it("ne propose pas de créer les familles à qui ne peut pas les créer", async () => {
    const user = userEvent.setup();
    vi.mocked(fetch).mockResolvedValue(Response.json({ data: {
      fingerprint: "aperçu",
      products: [{ reference: "TUBE-001", designation: "Tube inox 15 mm", kind: "excluded", changes: [], price_proposal: null,
        message: "Famille « Tuyauterie » absente du catalogue : produit non importé." }],
      price_count: 1,
      prices: [{ kind: "excluded", current_cents: null, current_unit: null, message: "Produit non importé." }],
      unresolved: { suppliers: [], families: [{ name: "Tuyauterie", product_lines: 1, price_lines: 1 }] },
      can_create_suppliers: true,
      can_create_families: false,
    } }));

    render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
    await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());

    const unresolved = await screen.findByRole("region", { name: "Lignes non importées" });
    expect(within(unresolved).getByText("Seul un administrateur peut créer les familles.")).toBeInTheDocument();
    expect(within(unresolved).queryByRole("button")).not.toBeInTheDocument();
  });

  describe("classeur MergeOne", () => {
    const ARTICLE_ID = "a0000000-0000-4000-8000-000000000001";
    const mergeOneFile = {
      format: "mergeone",
      version: "4.0",
      present: ["articles"],
      issues: [],
      headers: { articles: LEGACY_ARTICLE_COLUMNS.map((column) => column.header) },
      sheets: {
        articles: [{ row: 2, cells: [ARTICLE_ID, "DEMO-TUBE", "Tube démo galva", null, null, null, null, null, null, "ml", 1.9, "non"] }],
        tariffs: [], kits: [], kitLines: [],
      },
    };
    const preview = {
      fingerprint: "f".repeat(64),
      error_count: 0,
      change_count: 1,
      sheets: [{
        sheet: "articles", name: "Articles", counts: { created: 0, updated: 1, unchanged: 3, errors: 0 },
        rows: [{ row: 2, label: "DEMO-TUBE", status: "update", errors: [], notes: [],
          changes: [{ field: "Désignation", before: "Tube démo", after: "Tube démo galva" }] }],
      }],
    };

    it("compare le classeur sans correspondance de colonnes, montre l’ancien et le nouveau, puis l’importe en une fois", async () => {
      const user = userEvent.setup();
      mocks.readMergeOne.mockResolvedValue(mergeOneFile);
      const request = vi.fn(async (url: string) => Response.json({
        data: url.endsWith("/preview") ? preview : {
          created_products: 0, updated_products: 1, created_prices: 0, updated_prices: 0, created_kits: 0, updated_kits: 0,
          batch_id: BATCH_ID,
        },
      }));
      vi.stubGlobal("fetch", request);
      render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
      await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile("export-mergeone.xlsx"));

      const sheet = await screen.findByRole("region", { name: "Aperçu de la feuille Articles" });
      expect(within(sheet).getByText("1 modifié")).toBeInTheDocument();
      expect(within(sheet).getByText("3 inchangés")).toBeInTheDocument();
      expect(within(sheet).getByText("Tube démo")).toHaveClass("line-through");
      expect(within(sheet).getByText("Tube démo galva")).toBeInTheDocument();
      expect(mocks.parseWorkbook).not.toHaveBeenCalled();
      expect(request.mock.calls[0][0]).toBe("/api/catalogue/mergeone-workbook/preview");
      expect(JSON.parse(String((request.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
        version: "4.0",
        sheets: { articles: { headers: mergeOneFile.headers.articles, rows: mergeOneFile.sheets.articles } },
        source_name: "export-mergeone.xlsx",
      });

      await user.click(screen.getByRole("button", { name: "Confirmer l'import" }));
      await screen.findByText(/1 article créé|0 article créé/);
      const [url, options] = request.mock.calls[1] as unknown as [string, RequestInit];
      expect(url).toBe("/api/catalogue/mergeone-workbook/import");
      expect(JSON.parse(String(options.body))).toMatchObject({ preview_fingerprint: "f".repeat(64) });
      expect(mocks.onImported).toHaveBeenCalledWith(expect.objectContaining({ batch_id: BATCH_ID }));
    });

    it("refuse l’import tant qu’une ligne est en erreur", async () => {
      const user = userEvent.setup();
      mocks.readMergeOne.mockResolvedValue(mergeOneFile);
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: {
        ...preview, error_count: 1, change_count: 0,
        sheets: [{ ...preview.sheets[0], counts: { created: 0, updated: 0, unchanged: 0, errors: 1 },
          rows: [{ row: 2, label: "DEMO-TUBE", status: "error", changes: [], notes: [],
            errors: ["Cet ID MergeOne n’existe pas dans votre entreprise : rien n’est écrit pour cette ligne."] }] }],
      } })));
      render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
      await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());

      expect(await screen.findByText(/n’existe pas dans votre entreprise/)).toBeInTheDocument();
      expect(screen.getByText(/1 ligne est en erreur/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Confirmer l'import" })).toBeDisabled();
    });

    it("refuse un fichier qui n’est ni un classeur MergeOne ni un ancien modèle, sans rien envoyer", async () => {
      const user = userEvent.setup();
      mocks.readMergeOne.mockResolvedValue({ format: "unknown", issues: [{
        sheet: null, row: null, code: "NOT_A_MERGEONE_WORKBOOK",
        message: "Ce fichier n’est pas un classeur MergeOne : la feuille « Lisez-moi » est absente.",
      }] });
      render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
      await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), xlsxFile());

      expect(await screen.findByText(/n’est pas un classeur MergeOne/)).toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();
      expect(mocks.parseWorkbook).not.toHaveBeenCalled();
    });

    it("transmet le fichier une fois au même membre et à la même entreprise, après son choix", async () => {
      const user = userEvent.setup();
      const profile = { id: "user", tenant_id: "office", tenant_role: "admin" as const };
      mocks.profile.mockReturnValue({ profile });
      mocks.readMergeOne.mockResolvedValue({ format: "unknown", issues: [{
        sheet: null, row: null, code: "NOT_A_MERGEONE_WORKBOOK", message: "Modèle absent.",
      }] });
      const file = xlsxFile();
      render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
      await user.upload(screen.getByLabelText("2. Sélectionner le fichier XLSX"), file);
      const start = await screen.findByRole("button", { name: "Ouvrir l’aperçu du classeur" });
      expect(fetch).not.toHaveBeenCalled();
      expect(mocks.push).not.toHaveBeenCalled();
      await user.click(start);
      const ticket = new URL(mocks.push.mock.calls[0][0], "http://localhost").searchParams.get("file")!;
      expect(takeWorkbookFile(ticket, profile)).toBe(file);
      expect(takeWorkbookFile(ticket, profile)).toBeNull();
      await user.click(start);
      const other = new URL(mocks.push.mock.calls[1][0], "http://localhost").searchParams.get("file")!;
      expect(takeWorkbookFile(other, { ...profile, tenant_id: "another" })).toBeNull();
      mocks.profile.mockReset();
    });

    it("propose le modèle vide MergeOne", () => {
      render(<ProductPriceTemplateImport open onClose={vi.fn()} onImported={mocks.onImported} />);
      expect(screen.getByRole("link", { name: "Télécharger le modèle vide" })).toHaveAttribute(
        "href", "/api/catalogue/mergeone-workbook?scope=template");
    });
  });
});
