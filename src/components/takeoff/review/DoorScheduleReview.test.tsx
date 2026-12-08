import { act, fireEvent, render, screen, within } from "@testing-library/react";
import * as XLSX from "xlsx";
import { afterEach, expect, it, vi } from "vitest";

import { DoorScheduleReview } from "./DoorScheduleReview";

const downloads = vi.hoisted(() => [] as { blob: Blob; name: string }[]);
vi.mock("@/lib/takeoff/door-table-file-client", async () => {
  const { readDoorTableFile } = await import("@/lib/takeoff/door-schedule-import");
  return {
    readDoorTableInWorker: ({ file, kind, selection }: import("@/workers/door-table-file.worker").DoorTableWorkerRequest) =>
      readDoorTableFile(file, kind, selection),
  };
});
vi.mock("@/lib/browser-download", () => ({
  downloadBlob: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));
afterEach(() => {
  downloads.length = 0;
});

function fileOf(name: string, content: string | ArrayBuffer, read?: () => Promise<ArrayBuffer>) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content).buffer : content;
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: read ?? (async () => bytes.slice(0)) });
  return file;
}
function workbook(rows: (string | number)[][], sheet = "Quincaillerie") {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Indice A · fictif"], []]), "Garde");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}
const pick = (label: RegExp, file: File) => fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
const reconcile = () => fireEvent.click(screen.getByRole("button", { name: "Rapprocher portes et quincaillerie" }));
const gapsList = () => screen.getByRole("list", { name: "Écarts entre le plan et la nomenclature" });
const blobText = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.readAsText(blob);
});

it("imports the door schedule from a CSV and the sets from a workbook, then shows the gaps with the plan", async () => {
  render(<DoorScheduleReview marks={["P01", "P01", "P02", "P09"]} source="RDC fictif.pdf" />);
  pick(/^Nomenclature des portes/, fileOf("portes.csv", [
    "﻿Tableau des portes fictif",
    "Repère;Localisation;Nombre de vantaux;Ensemble de quincaillerie;Qté",
    "P01;Hall;2 vantaux;Q1;2",
    "P02;Bureau;1;Q2;2",
    "P03;Local;1;Q2;1",
    "P04;Archives;3;Q2;1",
  ].join("\r\n")));
  expect(await screen.findByText("3 ligne(s) retenue(s) · colonnes lues : repère « Repère », vantaux « Nombre de vantaux », "
    + "ensemble « Ensemble de quincaillerie », quantité « Qté »")).toBeTruthy();
  expect(screen.getByText("1 ligne(s) écartée(s)")).toBeTruthy();
  expect(screen.getByText("portes.csv, ligne 6 · P04 · vantaux « 3 » : 1 ou 2 attendu")).toBeTruthy();

  // The schedule alone already sets the plan's repères against it, the line left out included.
  const gaps = gapsList();
  expect(within(gaps).getByText("Sur le plan, absents de la nomenclature (1)")).toBeTruthy();
  expect(within(gaps).getByText("P09")).toBeTruthy();
  expect(within(gaps).getByText("P03 · 1 en nomenclature")).toBeTruthy();
  expect(within(gaps).getByText("P02 · 2 en nomenclature, 1 sur le plan")).toBeTruthy();
  expect(within(gaps).getByText("Nomenclature · portes.csv, ligne 6 · P04 · vantaux « 3 » : 1 ou 2 attendu")).toBeTruthy();
  expect(screen.getByText("Importez les ensembles pour compter la quincaillerie.")).toBeTruthy();

  pick(/^Ensembles de quincaillerie/, fileOf("ensembles.xlsx", workbook([
    ["Ensemble", "Désignation", "Qté par porte", "Qté par vantail"],
    ["Q1", "Paumelle", 0, 3],
    ["", "Serrure", 1, 0],
    ["Q2", "Paumelle", 0, 3],
  ])));
  expect(await screen.findByText("Feuille « Quincaillerie » · 3 ligne(s) retenue(s) · colonnes lues : ensemble « Ensemble », "
    + "article « Désignation », par ouverture « Qté par porte », par vantail « Qté par vantail »")).toBeTruthy();
  expect(screen.getByText("4 ouverture(s) · 5 vantail(aux) identifiés")).toBeTruthy();
  expect(screen.getByText("3 ouverture(s) sur 4 rapprochée(s) : la quincaillerie des autres n’est pas comptée.")).toBeTruthy();
  const parts = screen.getByRole("list", { name: "Quincaillerie comptée" });
  expect(within(parts).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Paumelle · 15", "Serrure · 2"]);

  // The hand-entry fields hold what was imported, and read it back the same way.
  expect((screen.getByLabelText(/^Nomenclature ·/) as HTMLTextAreaElement).value)
    .toBe("Repère;Vantaux;Ensemble;Quantité\nP01;2;Q1;2\nP02;1;Q2;2\nP03;1;Q2;1");
  reconcile();
  expect(screen.getByText("4 ouverture(s) · 5 vantail(aux) identifiés")).toBeTruthy();
});

it("keeps a set's line left out in the summary and the CSV, and a spreadsheet cannot run the cells", async () => {
  render(<DoorScheduleReview marks={["P01", "=1+1"]} source="@Plan.pdf" />);
  fireEvent.change(screen.getByLabelText(/^Nomenclature ·/), { target: { value: "P01;1;Q1" } });
  pick(/^Ensembles de quincaillerie/, fileOf("ensembles.csv", "Ensemble;Article;Par ouverture;Par vantail\nQ1;Paumelle;0;3\nQ1;Serrure;1,5;0"));
  expect(await screen.findByText("P01 · ensemble « Q1 » incomplet : 1 ligne(s) écartée(s)")).toBeTruthy();
  expect(within(gapsList()).getByText("Ensembles · ensembles.csv, ligne 3 · Q1 · Serrure · quantité « 1,5 » : nombre entier attendu"))
    .toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Télécharger le bilan (CSV)" }));
  expect(downloads.map((download) => download.name)).toEqual(["portes-rapprochement.csv"]);
  const lines = (await blobText(downloads[0]!.blob)).replace(/^﻿/, "").split("\r\n");
  expect(lines[0]).toBe("Source;'@Plan.pdf");
  expect(lines).toContain("Lignes écartées;1");
  expect(lines).toContain("Paumelle;;3");
  expect(lines).toContain("'=1+1;1;;;;absent de la nomenclature");
  expect(lines).toContain("Ensembles;ensembles.csv;3;Q1;Serrure · quantité « 1,5 » : nombre entier attendu");
});

it("lists the typed lines it cannot read among the gaps", () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan.pdf" />);
  fireEvent.change(screen.getByLabelText(/^Nomenclature ·/), { target: { value: "P01;4;Q1\n;2;Q1" } });
  reconcile();
  const gaps = gapsList();
  expect(within(gaps).getByText("P01 · saisie à la main, ligne 1 écartée (vantaux « 4 » : 1 ou 2 attendu)")).toBeTruthy();
  expect(within(gaps).getByText("Nomenclature · saisie à la main, ligne 2 · repère manquant")).toBeTruthy();
  expect(screen.getByText("0 ouverture(s) sur 1 rapprochée(s) : la quincaillerie des autres n’est pas comptée. "
    + "Vérifiez les repères des ouvertures dessinées.")).toBeTruthy();
});

it("says why a file is refused and hides the previous summary, and when no heading was recognised", async () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan.pdf" />);
  fireEvent.change(screen.getByLabelText(/^Nomenclature ·/), { target: { value: "P01;2;Q1" } });
  reconcile();
  expect(screen.getByText("Aucun écart : chaque repère du plan figure dans la nomenclature, et inversement.")).toBeTruthy();
  pick(/^Nomenclature des portes/, fileOf("plan.pdf", "%PDF-1.7"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "plan.pdf · Choisissez un fichier CSV ou Excel (.csv, .tsv, .xlsx, .xls).",
  );
  expect(screen.queryByRole("button", { name: "Télécharger le bilan (CSV)" })).toBeNull();
  pick(/^Nomenclature des portes/, fileOf("portes.csv", "P01;2;Q1"));
  expect(await screen.findByText("1 ligne(s) retenue(s) · aucun en-tête reconnu, colonnes lues dans l’ordre repère, vantaux, "
    + "ensemble, quantité")).toBeTruthy();
  expect(screen.getByText("Aucun écart : chaque repère du plan figure dans la nomenclature, et inversement.")).toBeTruthy();
});

it("keeps what is typed while a slower file is read", async () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan.pdf" />);
  let release: (bytes: ArrayBuffer) => void = () => {};
  const slow = fileOf("lent.csv", "", () => new Promise<ArrayBuffer>((resolve) => { release = resolve; }));
  pick(/^Nomenclature des portes/, slow);
  expect(screen.getByRole("status").textContent).toBe("Lecture du fichier…");
  const field = screen.getByLabelText(/^Nomenclature ·/) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "P01;1;Q1" } });
  expect(screen.queryByRole("status")).toBeNull();
  await act(async () => release(new TextEncoder().encode("P07;2;Q9").buffer));
  expect(field.value).toBe("P01;1;Q1");
  expect(screen.queryByText(/lent\.csv/)).toBeNull();
});

it("keeps the lines an import left out once the field is edited, until they are taken out of the summary", async () => {
  render(<DoorScheduleReview marks={["P01", "P02"]} source="Plan.pdf" />);
  pick(/^Nomenclature des portes/, fileOf("portes.csv", "Repère;Vantaux;Ensemble\nP01;1;Q1\nP02;4;Q1"));
  expect(await screen.findByText("P02 · portes.csv, ligne 3 écartée (vantaux « 4 » : 1 ou 2 attendu)")).toBeTruthy();
  const field = screen.getByLabelText(/^Nomenclature ·/) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: `${field.value}\nP03;1;Q1` } });
  reconcile();
  expect(screen.getByText("Modifié à la main depuis l’import : le bilan suit le texte saisi.")).toBeTruthy();
  expect(within(gapsList()).getByText("P02 · portes.csv, ligne 3 écartée (vantaux « 4 » : 1 ou 2 attendu)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retirer du bilan les éléments écartés" }));
  expect(screen.getByText("Éléments écartés retirés du bilan.")).toBeTruthy();
  expect(within(gapsList()).queryByText(/portes\.csv/)).toBeNull();
  expect(within(gapsList()).getByText("P02")).toBeTruthy();
});

it("shows no summary while a file is read, nor after a refused file until its table is typed", async () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan.pdf" />);
  fireEvent.change(screen.getByLabelText(/^Nomenclature ·/), { target: { value: "P01;2;Q1" } });
  reconcile();
  expect(screen.getByRole("button", { name: "Télécharger le bilan (CSV)" })).toBeTruthy();
  let release: (bytes: ArrayBuffer) => void = () => {};
  pick(/^Ensembles de quincaillerie/, fileOf("ensembles.csv", "", () => new Promise<ArrayBuffer>((resolve) => { release = resolve; })));
  expect(screen.queryByRole("button", { name: "Télécharger le bilan (CSV)" })).toBeNull();
  reconcile();
  expect(screen.getByRole("alert").textContent).toBe("Patientez : un fichier est en cours de lecture.");
  await act(async () => release(new TextEncoder().encode(";;\n").buffer));
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
    "ensembles.csv · Le fichier ne contient aucune ligne.",
    "Ensembles · le fichier « ensembles.csv » n’a pas été importé. Importez-en un autre ou modifiez le tableau à la main.",
  ]);
  expect(screen.queryByRole("button", { name: "Télécharger le bilan (CSV)" })).toBeNull();
  fireEvent.change(screen.getByLabelText(/^Ensembles ·/), { target: { value: "Q1;Paumelle;0;3" } });
  expect(screen.queryByRole("alert")).toBeNull();
  reconcile();
  expect(within(screen.getByRole("list", { name: "Quincaillerie comptée" })).getByText("Paumelle · 6")).toBeTruthy();
});

it("lets the estimator exclude a sheet and change the selected columns before reconciling again", async () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan fictif.pdf" />);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Repère", "Code de chiffrage", "Vantaux"], ["Fabricant-011", "P01", 2],
  ]), "RDC");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Repère", "Vantaux"], ["P08", 2],
  ]), "Variante");
  const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  pick(/^Nomenclature des portes/, fileOf("portes.xlsx", bytes));
  expect(within(await screen.findByRole("list", { name: "Écarts entre le plan et la nomenclature" })).getByText("P08")).toBeTruthy();
  fireEvent.click(screen.getByText("Choisir les feuilles et les colonnes"));
  const variante = screen.getByRole("group", { name: "Variante" });
  fireEvent.click(within(variante).getByRole("checkbox", { name: "Importer cette feuille" }));
  const rdc = screen.getByRole("group", { name: "RDC" });
  fireEvent.click(within(rdc).getByRole("checkbox", { name: "Choisir les colonnes à la main" }));
  fireEvent.change(within(rdc).getByRole("combobox", { name: "repère" }), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Appliquer à l’import" }));
  await within(await screen.findByRole("list", { name: "Écarts entre le plan et la nomenclature" }))
    .findByText("Nomenclature · feuille « Variante » · non lue : feuille non sélectionnée");
  expect(screen.getByText("1 ouverture(s) · 2 vantail(aux) identifiés")).toBeTruthy();
  expect(within(gapsList()).getByText("Nomenclature · feuille « Variante » · non lue : feuille non sélectionnée")).toBeTruthy();
  expect(within(gapsList()).queryByText("P08")).toBeNull();
});


it("keeps the active import and its diagnostics when a new mapping is refused", async () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan fictif.pdf" />);
  pick(/^Nomenclature des portes/, fileOf("portes.csv", "Repère;Vantaux\nP01;2\nP02;3"));
  await screen.findByText("Choisir les colonnes");
  fireEvent.click(screen.getByText("Choisir les colonnes"));
  fireEvent.click(screen.getByRole("checkbox", { name: "Choisir les colonnes à la main" }));
  fireEvent.change(screen.getByRole("combobox", { name: "repère" }), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Appliquer à l’import" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Les choix n’ont pas été appliqués.");
  expect(within(gapsList()).getByText("Nomenclature · portes.csv, ligne 3 · P02 · vantaux « 3 » : 1 ou 2 attendu")).toBeTruthy();
});
