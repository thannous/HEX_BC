import { cleanup,fireEvent,render,screen,waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const parseFileMock = vi.hoisted(() => vi.fn());
const fetchApiMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useFileParser", () => ({
  useFileParser: () => ({
    parseFile: parseFileMock,
  }),
}));

vi.mock("@/components/catalogue/api", () => ({
  fetchApi: fetchApiMock,
}));

import { PriceBookCsvImport } from "@/components/catalogue/PriceBookCsvImport";

const TEST_LOOKUPS = {
  suppliers: [{ id: "supplier-1", name: "CEDEO" }],
  products: [{ id: "product-1", reference: "TUBE-INOX-28", designation: "Tube inox 28" }],
};
const TEST_IMPORT_RESPONSE = {
  id: "import-1",
  filename: "mm.csv",
};

function renderImporter(onImported = vi.fn()) {
  return render(
    createElement(PriceBookCsvImport, {
      onImported,
      lookups: TEST_LOOKUPS,
    })
  );
}

function selectCsvFile(file: File) {
  const fileInput = document.getElementById("price-book-csv-input");
  expect(fileInput).toBeInstanceOf(HTMLInputElement);
  fireEvent.change(fileInput!, { target: { files: [file] } });
}

function analyzeSelectedFile() {
  fireEvent.click(screen.getByRole("button", { name: /Analyser/i }));
}

/** What the real CSV worker reads in a file. */
async function readWithCsvWorker(text: string): Promise<{ rows: Record<string, string>[]; rowLineNumbers: number[] }> {
  await import("@/workers/csv-parser.worker");
  const bytes = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  const postMessage = vi.spyOn(self, "postMessage").mockImplementation(() => {});
  self.onmessage!(new MessageEvent("message", { data: { requestId: "corrections", buffer } }));
  return postMessage.mock.lastCall![0];
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PriceBookCsvImport", () => {
  beforeEach(() => {
    parseFileMock.mockReset();
    fetchApiMock.mockReset();
  });

  it("exports correction CSV with expected columns for rows to fix", async () => {
    fetchApiMock.mockResolvedValueOnce(TEST_IMPORT_RESPONSE);
    parseFileMock.mockResolvedValue({
      mode: "worker",
      parser: "csv",
      detectedEncoding: "utf-8",
      rows: [
        {
          fournisseur: "INCONNU",
          reference_produit: "TUBE-INOX-28",
          prix_unitaire: "10,00",
          devise: "EUR",
        },
      ],
      rowLineNumbers: [2],
    });

    const createObjectURLMock = vi.fn<(object: Blob | MediaSource) => string>(
      () => "blob:price-book-corrections"
    );
    const revokeObjectURLMock = vi.fn<(url: string) => void>();
    URL.createObjectURL = createObjectURLMock;
    URL.revokeObjectURL = revokeObjectURLMock;

    const nativeCreateElement = document.createElement.bind(document);
    const anchorClickMock = vi.fn();
    const createdAnchors: HTMLAnchorElement[] = [];

    vi.spyOn(document, "createElement").mockImplementation(
      ((tagName: string) => {
        const element = nativeCreateElement(tagName as keyof HTMLElementTagNameMap);
        if (tagName.toLowerCase() === "a") {
          const anchor = element as HTMLAnchorElement;
          createdAnchors.push(anchor);
          vi.spyOn(anchor, "click").mockImplementation(anchorClickMock);
        }
        return element;
      }) as unknown as typeof document.createElement
    );

    const { container } = renderImporter();
    selectCsvFile(new File(["header"], "unknown.csv", { type: "text/csv" }));
    analyzeSelectedFile();

    await waitFor(() => {
      expect(container.textContent).toContain("Total détecté");
      expect(container.textContent).toContain("Importables");
      expect(container.textContent).toContain("Ignorées (hors périmètre)");
      expect(container.textContent).toContain("À corriger");
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Exporter les corrections CSV/i })
    );

    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    const csvBlob = createObjectURLMock.mock.calls[0][0];
    expect(csvBlob).toBeInstanceOf(Blob);
    const csvContent = await (csvBlob as Blob).text();

    expect(csvContent).toContain(
      "line_number;error_code;error_message;raw_supplier;raw_product;raw_price;suggested_fix"
    );
    expect(csvContent).toContain("SUPPLIER_UNKNOWN");
    expect(csvContent).toContain("INCONNU");

    expect(createdAnchors).toHaveLength(1);
    expect(createdAnchors[0].download).toBe("prix_import_corrections.csv");
    expect(createdAnchors[0].href).toBe("blob:price-book-corrections");
    expect(anchorClickMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:price-book-corrections");
  });

  it("prices no row shifted past the last heading, and says which", async () => {
    fetchApiMock.mockResolvedValue({ ...TEST_IMPORT_RESPONSE, id: "33333333-3333-4333-8333-333333333333" });
    const file = 'fournisseur,reference_produit,designation,conditionnement,prix_unitaire\n'
      + 'CEDEO,TUBE-INOX-28,"Tube 1/2", inox",10,12.50\nCEDEO,TUBE-INOX-28,Tube inox 28,10,3.00\n';
    parseFileMock.mockResolvedValueOnce({ mode: "worker", parser: "csv", ...(await readWithCsvWorker(file)) });
    render(createElement(PriceBookCsvImport, { onImported: vi.fn(), lookups: {
      suppliers: [{ id: "11111111-1111-4111-8111-111111111111", name: "CEDEO" }],
      products: [{ id: "22222222-2222-4222-8222-222222222222", reference: "TUBE-INOX-28", designation: "Tube inox 28" }],
    } }));
    selectCsvFile(new File([file], "prix.csv", { type: "text/csv" }));
    analyzeSelectedFile();

    // Its reason, in words: the code is not shown.
    const refused = (await screen.findByText(/^La ligne continue après la dernière colonne titrée/)).closest("tr")!;
    expect(refused).toHaveTextContent("La ligne continue après la dernière colonne titrée : donnez un titre à la colonne en plus, ou vérifiez les guillemets et les séparateurs de la ligne.");
    expect(refused).toHaveTextContent(/^2/);
    expect(document.body).toHaveTextContent(/Importables ?1Ignorées/);
  });

  it("exports the texts of the rows to fix as text cells and reads them back unchanged", async () => {
    const lookups = { ...TEST_LOOKUPS, products: [{ id: "11111111-1111-4111-8111-111111111111", designation: "-Tube\rcoudé" }] };
    const source = { fournisseur: "+Clim Fictive", designation: "-Tube\rcoudé", prix: "10,00" };
    fetchApiMock.mockResolvedValue(TEST_IMPORT_RESPONSE);
    parseFileMock.mockResolvedValueOnce({ mode: "worker", parser: "csv", rows: [source], rowLineNumbers: [2] });
    const createObjectURLMock = vi.fn<(object: Blob | MediaSource) => string>(() => "blob:corrections");
    URL.createObjectURL = createObjectURLMock;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(createElement(PriceBookCsvImport, { onImported: vi.fn(), lookups }));
    const exportCorrections = async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Exporter les corrections CSV/i }));
      return (createObjectURLMock.mock.lastCall![0] as Blob).text();
    };
    selectCsvFile(new File(["header"], "prix.csv", { type: "text/csv" }));
    analyzeSelectedFile();
    const corrections = await exportCorrections();
    expect(corrections).toContain(";'+Clim Fictive;\"'-Tube\rcoudé\";10,00;");

    parseFileMock.mockResolvedValueOnce({ mode: "worker", parser: "csv", ...(await readWithCsvWorker(corrections)) });
    selectCsvFile(new File([corrections], "prix_import_corrections.csv", { type: "text/csv" }));
    analyzeSelectedFile();
    // The article is found again and the supplier is still the file's own: the same row to fix, the same export.
    expect(await exportCorrections()).toBe(corrections);
  });
});
