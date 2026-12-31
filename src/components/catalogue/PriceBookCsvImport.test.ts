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
      "line_number;error_code;error_message;raw_supplier;raw_reference;raw_designation;raw_price;raw_unit;raw_currency;suggested_fix"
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
    expect(corrections).toContain(";'+Clim Fictive;;\"'-Tube\rcoudé\";10,00;;EUR;");

    parseFileMock.mockResolvedValueOnce({ mode: "worker", parser: "csv", ...(await readWithCsvWorker(corrections)) });
    selectCsvFile(new File([corrections], "prix_import_corrections.csv", { type: "text/csv" }));
    analyzeSelectedFile();
    // The article is found again and the supplier is still the file's own: the same row to fix, the same export.
    expect(await exportCorrections()).toBe(corrections);
  });
});

describe("the corrections file, loaded again in the same screen", () => {
  const SUPPLIER = "22222222-2222-4222-8222-222222222222";
  const OTHER_SUPPLIER = "22222222-2222-4222-8222-222222222223";
  const TUBE = "11111111-1111-4111-8111-111111111111";
  const VANNE = "11111111-1111-4111-8111-111111111112";
  const LOOKUPS = {
    suppliers: [{ id: SUPPLIER, name: "Négoce Fictif" }, { id: OTHER_SUPPLIER, name: "Comptoir Imaginaire" }],
    products: [
      { id: TUBE, reference: "TUBE-28", designation: "Tube inox 28" },
      { id: VANNE, reference: null, designation: "Vanne fictive (kg)" },
    ],
  };
  const IMPORT_BUTTON = { name: /Importer les lignes prêtes/i };
  const createObjectURLMock = vi.fn<(object: Blob | MediaSource) => string>(() => "blob:corrections");
  let suggestions: unknown[];

  beforeEach(() => {
    parseFileMock.mockReset();
    fetchApiMock.mockReset();
    suggestions = [];
    fetchApiMock.mockImplementation(async (url: string) => {
      if (url === "/api/prices/import/resolve") return { suggestions };
      return { ...TEST_IMPORT_RESPONSE, id: "33333333-3333-4333-8333-333333333333", created_count: 1 };
    });
    URL.createObjectURL = createObjectURLMock;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(createElement(PriceBookCsvImport, { onImported: vi.fn(), lookups: LOOKUPS }));
  });

  async function load(lines: string[]) {
    parseFileMock.mockResolvedValueOnce({ mode: "worker", parser: "csv", ...(await readWithCsvWorker(`${lines.join("\n")}\n`)) });
    selectCsvFile(new File(["prix"], "prix.csv", { type: "text/csv" }));
    analyzeSelectedFile();
    await screen.findByRole("button", IMPORT_BUTTON);
  }

  /** The lines of the exported file, its header first; no text of these tests holds a line break. */
  async function exportCorrections(): Promise<string[]> {
    fireEvent.click(await screen.findByRole("button", { name: /Exporter les corrections CSV/i }));
    return (await (createObjectURLMock.mock.lastCall![0] as Blob).text()).trimEnd().split("\n");
  }

  /** Code, supplier, reference, designation, price, unit and currency: what a rejected row must keep. */
  const kept = (lines: string[]) => lines.slice(1).map((line) => {
    const cells = line.split(";");
    return [cells[1], ...cells.slice(3, 9)].join(";");
  });

  /** Unedited, the file gives the same rows to fix and nothing to import. */
  async function expectSameRejectedRows(corrections: string[]) {
    await load(corrections);
    expect(screen.getByRole("button", IMPORT_BUTTON)).toBeDisabled();
    expect(kept(await exportCorrections())).toEqual(kept(corrections));
  }

  async function importedOffers() {
    const button = screen.getByRole("button", IMPORT_BUTTON);
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(fetchApiMock).toHaveBeenLastCalledWith("/api/prices", expect.anything()));
    return (JSON.parse(fetchApiMock.mock.lastCall![1].body).items as Record<string, unknown>[])
      .map((item) => [item.supplier_id, item.product_id, item.unit_price_cents, item.unit, item.currency]);
  }

  const edit = (lines: string[], from: string, to: string) => {
    expect(lines.join("\n")).toContain(from);
    return lines.map((line) => line.replace(from, to));
  };

  const GENERIC = [
    "fournisseur;reference;designation;prix;unite;devise",
    "Comptoir Imaginaire;TUBE-28;;9,00;ml;EUR",
    "Négoce Fictif;TUBE-28;Tube inox 28;10,00;m;EUR",
    "Négoce Fictif;TUBE-28;Tube inox 28;10,00;kg;EUR",
    "Négoce Fictif;TUBE-28;Tube inox 28;20,00;;EUR",
    "Négoce Fictif;TUBE-28;Tube inox 28;20,00;barre;EUR",
    "Négoce Fictif;TUBE-99;Coude absent;30,00;kg;usd",
    "Négoce Fictif;;Tube inos 28 (ml);40,00;;USD",
    "Négoce Fictif;TUBE-28;;à voir;ml;USD",
    // The only supplier of the rejected rows is not the one of this row: the whole file names two.
    ";TUBE-28;;50,00;ml;EUR",
    "Négoce Fictif;TUBE-28;;60,00;ml;EURO",
    "Négoce Fictif;=TUBE;-Coude;-1,00;;EUR",
  ];
  const GENERIC_KEPT = [
    "UNIT_CONFLICT;Négoce Fictif;TUBE-28;Tube inox 28;10,00;m;EUR",
    "UNIT_CONFLICT;Négoce Fictif;TUBE-28;Tube inox 28;10,00;kg;EUR",
    "UNIT_CONFLICT;Négoce Fictif;TUBE-28;Tube inox 28;20,00;;EUR",
    "UNIT_CONFLICT;Négoce Fictif;TUBE-28;Tube inox 28;20,00;barre;EUR",
    "PRODUCT_UNKNOWN;Négoce Fictif;TUBE-99;Coude absent;30,00;kg;USD",
    "PRODUCT_UNKNOWN;Négoce Fictif;;Tube inos 28 (ml);40,00;ml;USD",
    "PRICE_INVALID;Négoce Fictif;TUBE-28;;à voir;ml;USD",
    "SUPPLIER_REQUIRED;;TUBE-28;;50,00;ml;EUR",
    "ZOD_VALIDATION_ERROR;Négoce Fictif;TUBE-28;;60,00;ml;EURO",
    "PRODUCT_UNKNOWN;Négoce Fictif;'=TUBE;'-Coude;'-1,00;;EUR",
  ];
  // The unit is read in « Caracteristique », never in the precision that ends the joined designation.
  const MM_BDC = [
    "ID;Materiau;Dimension;Caracteristique;Precision;Devise;F1_nom;F1_prix;F1_ref;F1_URL;F2_nom;F2_prix;F3_nom;F3_prix",
    "TUBE-99;Inox;28;Tube soudé (ml);écroui;USD;Négoce Fictif;10,00;;;Comptoir Imaginaire;11,00;Inconnu;12,00",
    "TUBE-98;Inox;35;Tube soudé;longueur (ml);;Négoce Fictif;13,00;;;;;;",
    "TUBE-28;Inox;28;Tube soudé (ml);;;Négoce Fictif;14,00;;;;;;",
    "TUBE-28;Inox;28;Tube soudé (kg);;;Négoce Fictif;14,00;;;;;;",
  ];
  const MM_BDC_KEPT = [
    "PRODUCT_UNKNOWN;Négoce Fictif;TUBE-99;Inox - 28 - Tube soudé (ml) - écroui;10,00;ml;USD",
    "PRODUCT_UNKNOWN;Comptoir Imaginaire;TUBE-99;Inox - 28 - Tube soudé (ml) - écroui;11,00;ml;USD",
    "SUPPLIER_UNKNOWN;Inconnu;TUBE-99;Inox - 28 - Tube soudé (ml) - écroui;12,00;ml;USD",
    "PRODUCT_UNKNOWN;Négoce Fictif;TUBE-98;Inox - 35 - Tube soudé - longueur (ml);13,00;;EUR",
    "UNIT_CONFLICT;Négoce Fictif;TUBE-28;Inox - 28 - Tube soudé (ml);14,00;ml;EUR",
    "UNIT_CONFLICT;Négoce Fictif;TUBE-28;Inox - 28 - Tube soudé (kg);14,00;kg;EUR",
  ];

  it.each([["generic", GENERIC, GENERIC_KEPT], ["mm_bdc", MM_BDC, MM_BDC_KEPT]])(
    "gives the same rows to fix and accepts nothing when it was not edited (%s)", async (_profile, file, rows) => {
      await load(file);
      const corrections = await exportCorrections();
      expect(kept(corrections)).toEqual(rows);
      await expectSameRejectedRows(corrections);
    });

  it.each([
    ["generic, a reference", GENERIC, ";TUBE-99;", ";TUBE-28;", [SUPPLIER, TUBE, 3000, "kg", "USD"]],
    ["generic, a designation", GENERIC, ";Tube inos 28 (ml);", ";Tube inox 28;", [SUPPLIER, TUBE, 4000, "ml", "USD"]],
    ["generic, a designation whose name states a unit", GENERIC, ";'=TUBE;'-Coude;'-1,00;", ";;Vanne fictive (kg);1,00;",
      [SUPPLIER, VANNE, 100, null, "EUR"]],
    ["mm_bdc, a reference", MM_BDC, ";TUBE-98;", ";TUBE-28;", [SUPPLIER, TUBE, 1300, null, "EUR"]],
    ["mm_bdc, a designation", MM_BDC, "Comptoir Imaginaire;TUBE-99;Inox - 28 - Tube soudé (ml) - écroui",
      "Comptoir Imaginaire;TUBE-99;Tube inox 28", [OTHER_SUPPLIER, TUBE, 1100, "ml", "USD"]],
  ])("imports a corrected row with its unit and its currency (%s)", async (_case, file, from, to, offer) => {
    await load(file);
    await load(edit(await exportCorrections(), from, to));
    expect(await importedOffers()).toEqual([offer]);
  });

  it("imports the offer kept of two in conflict at its own unit", async () => {
    await load(GENERIC);
    const corrections = await exportCorrections();
    await load(corrections.filter((line) => !line.includes(";10,00;m;") && !line.includes(";20,00;barre;")));
    expect(await importedOffers()).toEqual([[SUPPLIER, TUBE, 1000, "kg", "EUR"], [SUPPLIER, TUBE, 2000, null, "EUR"]]);
  });

  it.each([
    ["generic", ["fournisseur;reference;designation;prix", "Inconnu;;Vanne fictif;10,00", "Inconnu;VF-1;Robinet;12,00"],
      ["Inconnu;;Vanne fictif;10,00;;EUR", "Inconnu;VF-1;Robinet;12,00;;EUR"]],
    ["mm_bdc", ["ID;Materiau;Caracteristique;F1_nom;F1_prix;F1_ref", "VF-1;Laiton;Robinet;Inconnu;12,00;"],
      ["Inconnu;VF-1;Laiton - Robinet;12,00;;EUR"]],
  ])("keeps the file's own article, never the one a resolution wrote over it (%s)", async (_profile, file, rows) => {
    suggestions = ["Vanne fictif", "VF-1"].map((input) => ({
      type: "product", input, matches: [{ id: VANNE, value: "Vanne fictive (kg)", confidence: 0.9 }],
    }));
    await load(file);
    fireEvent.click(screen.getByRole("button", { name: /Résoudre automatiquement/i }));
    await screen.findByText("Résolution automatique appliquée.");
    const corrections = await exportCorrections();
    expect(kept(corrections).map((row) => row.slice(row.indexOf(";") + 1))).toEqual(rows);
  });

  it.each([
    ["designation", "Tube inox 2", TUBE, "TUBE-28"],
    ["reference", "Vanne fict", VANNE, "Vanne fictive (kg)"],
  ])("resolves a %s by product id without changing the offer", async (column, input, id, value) => {
    suggestions = [{ type: "product", input, matches: [{ id, value, confidence: 0.9 }] }];
    await load([`fournisseur;${column};prix;unite`, `Négoce Fictif;${input};10,00;ml`]);
    fireEvent.click(screen.getByRole("button", { name: /Résoudre automatiquement/i }));
    await screen.findByText("Résolution automatique appliquée.");
    expect(await importedOffers()).toEqual([[SUPPLIER, id, 1000, "ml", "EUR"]]);
  });

  it("does not select the first product when the best scores tie", async () => {
    suggestions = [{ type: "product", input: "Tube", matches: [
      { id: TUBE, value: "TUBE-28", confidence: 0.9 }, { id: VANNE, value: "Tube 32", confidence: 0.9 },
    ] }];
    await load(["fournisseur;reference;prix", "Négoce Fictif;Tube;10,00"]);
    fireEvent.click(screen.getByRole("button", { name: /Résoudre automatiquement/i }));
    await screen.findByText("Aucune résolution automatique fiable n’a été trouvée.");
    expect(screen.getByRole("button", IMPORT_BUTTON)).toBeDisabled();
  });

  it("discards product resolutions and the previous preview when a column changes", async () => {
    suggestions = [{ type: "product", input: "Tube inox 2", matches: [{ id: TUBE, value: "TUBE-28", confidence: 0.9 }] }];
    await load(["fournisseur;reference;prix", "Négoce Fictif;Tube inox 2;10,00"]);
    fireEvent.click(screen.getByRole("button", { name: /Résoudre automatiquement/i }));
    await screen.findByText("Résolution automatique appliquée.");
    expect(screen.getByRole("button", IMPORT_BUTTON)).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Champ cible pour reference"), { target: { value: "product_designation" } });
    expect(screen.queryByRole("button", IMPORT_BUTTON)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mettre à jour l’aperçu" }));
    expect(await screen.findByRole("button", IMPORT_BUTTON)).toBeDisabled();
  });

  const SHIFTED = [
    "fournisseur;reference;designation;conditionnement;prix;unite",
    'Négoce Fictif;TUBE-28;"Tube 1/2"; inox";10;12,50;ml',
    "Négoce Fictif;TUBE-28;Tube inox 28;10;3,00;ml",
  ];

  it("never prices a shifted row with the value of another column, until its values were checked", async () => {
    await load(SHIFTED);
    const corrections = await exportCorrections();
    // « 10 » stood under the price: the file leaves it out and says what to do.
    expect(kept(corrections)).toEqual(["ROW_PAST_HEADINGS;Négoce Fictif;TUBE-28;Tube 1/2;;12,50;EUR"]);
    expect(corrections[1]).toContain("saisir le prix et vider la case error_code.");
    await expectSameRejectedRows(corrections);

    // The values alone do not say that the others were checked.
    const corrected = edit(corrections, ";Tube 1/2;;12,50;", ";Tube 1/2;12,50;ml;");
    await load(corrected);
    const refused = screen.getByText(/puis videz sa case error_code/).closest("tr")!;
    expect(refused).not.toHaveTextContent(/Donner un titre/);
    expect(kept(await exportCorrections())).toEqual(["ROW_PAST_HEADINGS;Négoce Fictif;TUBE-28;Tube 1/2;12,50;ml;EUR"]);
    await load(edit(corrected, "ROW_PAST_HEADINGS", ""));
    expect(await importedOffers()).toEqual([[SUPPLIER, TUBE, 1250, "ml", "EUR"]]);
  });

  it("asks for the price of a shifted row once its error_code column was deleted", async () => {
    await load(SHIFTED);
    const columns = (line: string) => line.split(";").slice(3, 9).join(";");
    await load((await exportCorrections()).map(columns));
    expect(screen.getByRole("button", IMPORT_BUTTON)).toBeDisabled();
    expect(kept(await exportCorrections())).toEqual(["PRICE_REQUIRED;Négoce Fictif;TUBE-28;Tube 1/2;;12,50;EUR"]);
  });

  it("chooses no offer of a conflict because a note without a title shifted the other one", async () => {
    await load(["fournisseur;reference;prix;unite", "Négoce Fictif;TUBE-28;10,00;ml", "Négoce Fictif;TUBE-28;10,00;kg"]);
    const [header, ml, kg] = await exportCorrections();
    await load([header!, ml!, `${kg};la bonne`]);
    expect(screen.getByRole("button", IMPORT_BUTTON)).toBeDisabled();
    const corrections = await exportCorrections();
    expect(kept(corrections)).toEqual([
      "UNIT_CONFLICT;Négoce Fictif;TUBE-28;;10,00;ml;EUR",
      "ROW_PAST_HEADINGS;Négoce Fictif;TUBE-28;;;kg;EUR",
    ]);
    await expectSameRejectedRows(corrections);
    await load([header!, kg!]);
    expect(await importedOffers()).toEqual([[SUPPLIER, TUBE, 1000, "kg", "EUR"]]);
  });

  it("asks for the unit of the offers in conflict once the raw_unit column was deleted", async () => {
    await load(["fournisseur;designation;prix;unite", "Négoce Fictif;Vanne fictive (kg);10,00;ml", "Négoce Fictif;Vanne fictive (kg);10,00;barre"]);
    const withoutUnit = (await exportCorrections()).map((line) => line.split(";").toSpliced(7, 1).join(";"));
    await load(withoutUnit);
    expect(screen.getByRole("button", IMPORT_BUTTON)).toBeDisabled();
    expect(kept(await exportCorrections())).toEqual(Array(2).fill("UNIT_REQUIRED;Négoce Fictif;;Vanne fictive (kg);10,00;;EUR"));
  });

  it("counts the unknown supplier of an offer whose unit is missing", async () => {
    await load([
      "line_number;error_code;error_message;raw_supplier;raw_product;raw_price;suggested_fix",
      "2;UNIT_CONFLICT;Même article à deux unités;Négoce Renommé;Tube inox 28;10,00;Garder une seule des offres",
    ]);
    expect(document.body).toHaveTextContent(/Fournisseurs inconnus ?: ?1/);
  });

  it("reads a file exported before the unit and the currency, and refuses its offers in conflict", async () => {
    const previous = [
      "line_number;error_code;error_message;raw_supplier;raw_product;raw_price;suggested_fix",
      "2;UNIT_CONFLICT;Même article à deux unités;Négoce Fictif;Tube inox 28;10,00;Garder une seule des offres",
      "3;UNIT_CONFLICT;Même article à deux unités;Négoce Fictif;TUBE-28;10,00;Garder une seule des offres",
      "4;PRODUCT_UNKNOWN;Produit inconnu : référence, prix;Négoce Fictif;Tube inox 28;12,00;Vérifier la référence",
    ];
    await load(previous);
    const corrections = await exportCorrections();
    expect(kept(corrections)).toEqual([
      "UNIT_REQUIRED;Négoce Fictif;;Tube inox 28;10,00;;EUR",
      "UNIT_REQUIRED;Négoce Fictif;;TUBE-28;10,00;;EUR",
    ]);
    expect(await importedOffers()).toEqual([[SUPPLIER, TUBE, 1200, null, "EUR"]]);

    await expectSameRejectedRows(corrections);
    await load(edit(corrections, ";Tube inox 28;10,00;;", ";Tube inox 28;10,00;ml;"));
    expect(await importedOffers()).toEqual([[SUPPLIER, TUBE, 1000, "ml", "EUR"]]);
  });

  it.each([
    ["as exported", "", ""],
    ["with a raw_unit column added and left empty", ";raw_unit", ";"],
  ])("never gives an offer in conflict the unit its designation ends with, in a file of the former format (%s)", async (_case, header, cell) => {
    await load([
      `line_number;error_code;error_message;raw_supplier;raw_product;raw_price;suggested_fix${header}`,
      `2;UNIT_CONFLICT;Même article à deux unités;Négoce Fictif;Vanne fictive (kg);10,00;Garder une seule des offres${cell}`,
      `3;UNIT_CONFLICT;Même article à deux unités;Négoce Fictif;Vanne fictive (kg);10,00;Garder une seule des offres${cell}`,
      `4;PRICE_INVALID;Prix invalide;Négoce Fictif;Vanne fictive (kg);12,00;Vérifier le prix${cell}`,
    ]);
    const corrections = await exportCorrections();
    expect(kept(corrections)).toEqual(Array(2).fill("UNIT_REQUIRED;Négoce Fictif;;Vanne fictive (kg);10,00;;EUR"));
    expect(await importedOffers()).toEqual([[SUPPLIER, VANNE, 1200, "kg", "EUR"]]);
    await expectSameRejectedRows(corrections);
  });
});
