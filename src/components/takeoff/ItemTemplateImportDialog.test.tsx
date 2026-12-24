import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";

import { PersonalItemTemplateEditor } from "./PersonalItemTemplateEditor";

// A member brings an existing list into their own template (fictional lines only). Ways it could mislead: a row left
// out without a word, a column of prices taken into the template, a saved template before the member's click, a
// re-imported line that loses its identity.
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const { downloadBlobMock } = vi.hoisted(() => ({ downloadBlobMock: vi.fn() }));
vi.mock("@/lib/browser-download", () => ({ downloadBlob: downloadBlobMock }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/dashboard/takeoff/gabarits" }));
vi.mock("@/app/dashboard/takeoff/gabarits/actions", () => ({
  savePersonalTemplateAction: vi.fn(), deletePersonalTemplateAction: vi.fn(),
  listItemTemplatesForAgentAction: vi.fn(), readItemTemplateForAgentAction: vi.fn(),
}));

import { savePersonalTemplateAction } from "@/app/dashboard/takeoff/gabarits/actions";

const TENANT = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0001";
const OWN = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0002";
const USER = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0003";
const initial: ItemTemplateDefinition = { contract: 1, title: "Mon gabarit", families: [
  { id: "evacuations", title: "Évacuations", lines: [{ id: "poste-1", label: "Tube PVC Ø 100", expectedUnit: "ml",
    measurementBasis: null, qualifiers: {}, synonyms: [], reference: "K_TuyPVCDi_100" }] },
] };

function csvFile(name: string, text: string) {
  const file = new File([text], name, { type: "text/csv" });
  const bytes = new TextEncoder().encode(text);
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
  return file;
}

async function importFile(file: File) {
  fireEvent.click(screen.getByRole("button", { name: "Importer un fichier" }));
  const dialog = await screen.findByRole("dialog", { name: "Importer un fichier" });
  expect(within(dialog).getByText("Aucun fichier choisi")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Fichier du gabarit Choisir un fichier" })).toBeVisible();
  fireEvent.change(pickerOf(dialog), { target: { files: [file] } });
  await within(dialog).findByTestId("item-template-import-reading");
  // In French, with the name of the file read, and a button to choose another.
  expect(within(dialog).getByText(file.name)).toBeVisible();
  // The field's label names the trigger, with the button's own text.
  expect(within(dialog).getByRole("button", { name: "Fichier du gabarit Choisir un autre fichier" })).toBeVisible();
  expect(document.body.textContent).not.toMatch(/Choose File|No file chosen|accepted/);
  return dialog;
}

beforeEach(() => vi.mocked(savePersonalTemplateAction).mockResolvedValue({ ok: true, data: undefined }));
/** The live region that says `text` (the file input announces its own choice in another one). */
function statusSaying(container: HTMLElement, text: string) {
  return within(container).getAllByRole("status").filter((status) => status.textContent?.includes(text));
}

/** The system picker's input behind « Choisir un fichier »: what the iPad's file picker fills. */
function pickerOf(dialog: HTMLElement) {
  return dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("importing a file into the member's own template", () => {
  const quote = [
    "Code;Désignation;U;Qté;PU HT",
    ";Évacuations;;;",
    "K_TuyPVCDi_100;Tube PVC Ø 100 renforcé;ml;12;8,50",
    ";Regard 40 × 40;u;2;40",
    ";;m;3;5",
    ";Appareils;;;",
    "Car.bri.250;Lavabo céramique;u;6;90",
    "Car.bri.250;lavabo  céramique;U;1;90",
  ].join("\n");

  it("takes no line from a row shifted past the last heading, unless the member reads a column there", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(csvFile("liste-fictive.csv", 'Famille;Désignation;Unité;\nRobinets;"Vanne 1/2"; laiton";u\nRobinets;Clapet;u;\n'));

    const refused = "Ligne 2 : La ligne continue après la dernière colonne titrée : donnez un titre à la colonne en plus, ou vérifiez les guillemets et les séparateurs de la ligne.";
    expect(within(dialog).getByText(refused)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Reprendre 1 poste" })).toBeEnabled();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Contenu de la colonne Colonne 4" }), { target: { value: "synonyms" } });
    expect(within(dialog).queryByText(refused)).toBeNull();
  });

  it("takes no line from a shifted row once a column without a heading inside the table is read", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(csvFile("liste-fictive.csv", 'Famille;;Unité\nRobinets;"Vanne 1/2"; laiton";u\nRobinets;Clapet;u\n'));
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Contenu de la colonne Colonne 2" }), { target: { value: "label" } });

    expect(within(dialog).getByText(/^Ligne 2 : La ligne continue après la dernière colonne titrée/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Reprendre 1 poste" })).toBeEnabled();
  });

  it("recognises the columns, ignores the prices, lists the rows it leaves out, and fills the editor unsaved", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(csvFile("devis-fictif.csv", quote));

    expect(within(dialog).getByRole("combobox", { name: "Contenu de la colonne Code" })).toHaveValue("reference");
    expect(within(dialog).getByRole("combobox", { name: "Contenu de la colonne Désignation" })).toHaveValue("label");
    expect(within(dialog).getByRole("combobox", { name: "Contenu de la colonne Qté" })).toHaveValue("");
    expect(within(dialog).getByText(/un gabarit ne porte ni quantité ni prix\. Ignorées ici : Qté, PU HT\./)).toBeVisible();
    expect(within(dialog).getByTestId("item-template-import-reading")).toHaveTextContent(
      "3 postes lus dans 2 familles. 1 ligne en erreur non reprise. 1 doublon regroupé.");
    expect(statusSaying(dialog,
      "2 postes ajoutés, 1 mis à jour, 0 poste retiré : rien n’est enregistré avant votre enregistrement.")).toHaveLength(1);
    expect(within(within(dialog).getByRole("region", { name: /^Lignes non reprises/ })).getByText("Ligne 5 : Désignation manquante.")).toBeVisible();
    expect(within(dialog).getByText("Ligne 8 : Même poste que la ligne 7 : regroupé.")).toBeVisible();
    // A row in error would retire its line: « Remplacer » waits for a file without errors, « Ajouter » stays.
    expect(within(dialog).getByRole("radio", { name: /Remplacer les postes \(indisponible\)/ })).toBeDisabled();
    expect(within(dialog).getByText(/Indisponible tant que des lignes sont en erreur/)).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: /Ajouter aux postes/ })).toBeChecked();

    fireEvent.click(within(dialog).getByRole("button", { name: "Reprendre 3 postes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(statusSaying(document.body,
      "3 postes repris de « devis-fictif.csv » (2 ajoutés, 1 mis à jour) : vérifiez-les, puis enregistrez votre gabarit.")).toHaveLength(1);
    // The line of the same reference in the same family keeps its identity and takes the file's designation.
    expect(screen.getByRole("textbox", { name: "Désignation du poste poste-1" })).toHaveValue("Tube PVC Ø 100 renforcé");
    const lavabo = screen.getByDisplayValue("Lavabo céramique");
    const id = lavabo.id.replace(/^designation-/, "");
    expect(screen.getByRole("textbox", { name: `Référence du poste ${id}` })).toHaveValue("Car.bri.250");
    expect(savePersonalTemplateAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer mon gabarit" }));
    await waitFor(() => expect(savePersonalTemplateAction).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(savePersonalTemplateAction).mock.calls[0]![2] as ItemTemplateDefinition;
    expect(saved.families.map(({ title, lines }) => [title, lines.map(({ label, reference }) => [label, reference ?? null])])).toEqual([
      ["Évacuations", [["Tube PVC Ø 100 renforcé", "K_TuyPVCDi_100"], ["Regard 40 × 40", null]]],
      ["Appareils", [["Lavabo céramique", "Car.bri.250"]]],
    ]);
  });

  it("lets the member correct a column and replace the editor's lines", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(csvFile("liste.csv", "Famille;Libellé;Unité;Note\nChauffage;Radiateur acier;u;Logements\n"));
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Contenu de la colonne Note" }), { target: { value: "scope" } });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Remplacer les postes/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Reprendre 1 poste" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("textbox", { name: "Désignation du poste poste-1" })).toBeNull();
    const radiateur = screen.getByDisplayValue("Radiateur acier");
    const id = radiateur.id.replace(/^designation-/, "");
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Discriminants et synonymes du poste ${id}`) }));
    expect(screen.getByRole("textbox", { name: `Périmètre du poste ${id}` })).toHaveValue("Logements");
  });

  it("says when the file may not have been read whole, and keeps « Remplacer » off", async () => {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([["Famille", "Désignation", "Unité"], ["Réseaux", "Tube cuivre", "m"]]);
    XLSX.utils.sheet_add_aoa(sheet, [["Réseaux", "Tube caché", "m"]], { origin: "A1202" });
    XLSX.utils.book_append_sheet(book, sheet, "Bordereau");
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    const file = new File([bytes], "clairseme.xlsx");
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(file);
    expect(within(dialog).getByText(/^Le fichier va au-delà de 1.200 lignes : seules les 1.200 premières ont été lues\.$/)).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: /Remplacer les postes \(indisponible\)/ })).toBeDisabled();
    expect(within(dialog).getByText(/le fichier n’a peut-être pas été lu en entier/)).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: /Ajouter aux postes/ })).toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Reprendre 1 poste" })).toBeEnabled();
  });

  it("names the row of a repeated ID poste with another definition, and refuses a CSV with an open quote", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(csvFile("conflit.csv", [
      "Famille;ID poste;Désignation;Unité;Base de mesure",
      "Réseaux;tube;Tube cuivre;m;Longueur suivant axe",
      "Réseaux;tube;Tube cuivre;m;Longueur hors raccords",
    ].join("\n")));
    expect(within(dialog).getByText("Ligne 3 : Même ID poste que la ligne 2 avec une autre définition.")).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: /Remplacer les postes \(indisponible\)/ })).toBeDisabled();

    fireEvent.change(pickerOf(dialog), { target: { files: [csvFile("ouvert.csv", "Famille;Désignation;Unité\nRéseaux;Tube;m\nRéseaux;\"Vanne;u\nRéseaux;Coude;u\n")] } });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Le fichier CSV contient un guillemet non refermé (à partir de la ligne 3) : corrigez-le puis réessayez.");
    expect(within(dialog).queryByTestId("item-template-import-reading")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Reprendre les postes" })).toBeDisabled();
  });

  it("drops a read the member gave up on: the dialog reopens empty", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "Importer un fichier" }));
    const dialog = await screen.findByRole("dialog", { name: "Importer un fichier" });
    let release: ((bytes: ArrayBuffer) => void) | undefined;
    const slow = new File(["…"], "lent.csv", { type: "text/csv" });
    Object.defineProperty(slow, "arrayBuffer", { value: () => new Promise<ArrayBuffer>((resolve) => { release = resolve; }) });
    fireEvent.change(pickerOf(dialog), { target: { files: [slow] } });
    await waitFor(() => expect(release).toBeDefined());
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => release!(new TextEncoder().encode("Famille;Désignation;Unité\nRéseaux;Tube cuivre;m\n").buffer));

    fireEvent.click(screen.getByRole("button", { name: "Importer un fichier" }));
    const reopened = await screen.findByRole("dialog", { name: "Importer un fichier" });
    expect(within(reopened).getByText("Aucun fichier choisi")).toBeVisible();
    expect(within(reopened).queryByTestId("item-template-import-reading")).toBeNull();
    expect(within(reopened).getByRole("button", { name: "Reprendre les postes" })).toBeDisabled();
  });

  it("offers the file to fill, which reads back as an empty « Gabarit » sheet and says so", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "Importer un fichier" }));
    const dialog = await screen.findByRole("dialog", { name: "Importer un fichier" });
    expect(within(dialog).getByText("Pas encore de fichier ? Téléchargez le fichier à remplir : collez-y votre liste, puis importez-le.")).toBeVisible();
    const skeleton = within(dialog).getByRole("button", { name: "Télécharger le fichier à remplir (.xlsx)" });
    expect(skeleton).toBeVisible();
    fireEvent.click(skeleton);
    await waitFor(() => expect(downloadBlobMock).toHaveBeenCalledTimes(1));
    const [blob, name] = downloadBlobMock.mock.calls[0]! as [Blob, string];
    expect(name).toBe("Gabarit_a_remplir_MergeOne.xlsx");

    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
    const file = new File([bytes], name);
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice(0) });
    fireEvent.change(pickerOf(dialog), { target: { files: [file] } });
    expect(await within(dialog).findByTestId("item-template-import-reading")).toHaveTextContent(/^0 poste lu dans 0 famille\.$/);
    expect(within(dialog).getByRole("combobox", { name: "Feuille" })).toHaveDisplayValue("Gabarit");
    expect(within(dialog).getByText("L’onglet « Gabarit » est vide : collez-y votre liste, puis importez de nouveau.")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Reprendre les postes" })).toBeDisabled();
    expect(savePersonalTemplateAction).not.toHaveBeenCalled();
  });

  it("puts a list without families into « Postes » and says so, « Remplacer » still offered", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    const dialog = await importFile(csvFile("liste-nue.csv",
      "Famille;Désignation;Unité\n;Tube PER Ø16;\n;Nourrice 4 départs;\nChauffage;Radiateur acier;u\n;Robinet thermostatique;u\n"));
    expect(within(dialog).getByTestId("item-template-import-reading")).toHaveTextContent(
      "4 postes lus dans 2 familles. 2 postes sans famille rangés dans « Postes ». Base de mesure déduite de l’unité pour 2 postes.");
    expect(within(dialog).queryByRole("region", { name: /^Lignes non reprises/ })).toBeNull();
    expect(within(dialog).getByRole("radio", { name: /^Remplacer les postes/ })).toBeEnabled();
  });

  it("refuses a file it cannot read, and offers nothing to take", async () => {
    render(<PersonalItemTemplateEditor tenantId={TENANT} userId={USER} target={{ id: OWN, revision: 3 }} initialDefinition={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "Importer un fichier" }));
    const dialog = await screen.findByRole("dialog", { name: "Importer un fichier" });
    fireEvent.change(pickerOf(dialog), { target: { files: [csvFile("plan.pdf", "%PDF")] } });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Choisissez un fichier .xlsx, .csv ou .json.");
    expect(within(dialog).getByRole("button", { name: "Reprendre les postes" })).toBeDisabled();
  });
});
