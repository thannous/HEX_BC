import { fireEvent, render, screen, within } from "@testing-library/react";
import * as XLSX from "xlsx";
import { afterEach, expect, it, vi } from "vitest";

import { DoorScheduleReview } from "./DoorScheduleReview";

const downloads = vi.hoisted(() => [] as { blob: Blob; name: string }[]);
vi.mock("@/lib/browser-download", () => ({
  downloadBlob: (blob: Blob, name: string) => downloads.push({ blob, name }),
}));
afterEach(() => {
  downloads.length = 0;
});

function fileOf(name: string, content: string | ArrayBuffer) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content).buffer : content;
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice(0) });
  return file;
}
function workbook(rows: (string | number)[][], sheet = "Quincaillerie") {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Indice A · fictif"], []]), "Garde");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}
const pick = (label: RegExp, file: File) => fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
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
  expect(await screen.findByText("portes.csv · 3 ligne(s) retenue(s)")).toBeTruthy();
  expect(screen.getByText("1 ligne(s) écartée(s)")).toBeTruthy();
  expect(screen.getByText("Ligne 6 · P04 · vantaux « 3 » : 1 ou 2 attendu")).toBeTruthy();

  // The schedule alone already sets the plan's repères against it.
  const gaps = screen.getByRole("list", { name: "Écarts entre le plan et la nomenclature" });
  expect(within(gaps).getByText("Sur le plan, absents de la nomenclature (1)")).toBeTruthy();
  expect(within(gaps).getByText("P09")).toBeTruthy();
  expect(within(gaps).getByText("P03 · 1 en nomenclature")).toBeTruthy();
  expect(within(gaps).getByText("P02 · 2 en nomenclature, 1 sur le plan")).toBeTruthy();
  expect(screen.getByText("Importez les ensembles pour compter la quincaillerie.")).toBeTruthy();

  pick(/^Ensembles de quincaillerie/, fileOf("ensembles.xlsx", workbook([
    ["Ensemble", "Désignation", "Qté par porte", "Qté par vantail"],
    ["Q1", "Paumelle", 0, 3],
    ["", "Serrure", 1, 0],
    ["Q2", "Paumelle", 0, 3],
  ])));
  expect(await screen.findByText("ensembles.xlsx · feuille « Quincaillerie » · 3 ligne(s) retenue(s)")).toBeTruthy();
  expect(screen.getByText("4 ouverture(s) · 5 vantail(aux) identifiés")).toBeTruthy();
  expect(screen.getByText("3 ouverture(s) sur 4 rapprochée(s) : la quincaillerie des autres n’est pas comptée.")).toBeTruthy();
  const parts = screen.getByRole("list", { name: "Quincaillerie comptée" });
  expect(within(parts).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Paumelle · 15", "Serrure · 2"]);

  // The hand-entry fields hold what was imported, and read it back the same way.
  expect((screen.getByLabelText(/^Nomenclature ·/) as HTMLTextAreaElement).value)
    .toBe("Repère;Vantaux;Ensemble;Quantité\nP01;2;Q1;2\nP02;1;Q2;2\nP03;1;Q2;1");
  fireEvent.click(screen.getByRole("button", { name: "Rapprocher portes et quincaillerie" }));
  expect(screen.getByText("4 ouverture(s) · 5 vantail(aux) identifiés")).toBeTruthy();
});

it("downloads the summary as a CSV whose cells a spreadsheet cannot run", async () => {
  render(<DoorScheduleReview marks={["=1+1"]} source="@Plan.pdf" />);
  fireEvent.change(screen.getByLabelText(/^Nomenclature ·/), { target: { value: "P01;1;Q1" } });
  fireEvent.change(screen.getByLabelText(/^Ensembles ·/), { target: { value: "Q1;-Béquille;1;0" } });
  fireEvent.click(screen.getByRole("button", { name: "Rapprocher portes et quincaillerie" }));
  expect(screen.getByText("Aucun article de quincaillerie compté.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Télécharger le bilan (CSV)" }));
  expect(downloads.map((download) => download.name)).toEqual(["portes-rapprochement.csv"]);
  const lines = (await blobText(downloads[0]!.blob)).replace(/^﻿/, "").split("\r\n");
  expect(lines[0]).toBe("Source;'@Plan.pdf");
  expect(lines).toContain("'=1+1;1;;;;absent de la nomenclature");
  expect(lines).toContain("P01;0;;1;Q1;non repéré sur le plan");
});

it("names the typed lines to correct instead of reconciling them", () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan.pdf" />);
  fireEvent.change(screen.getByLabelText(/^Nomenclature ·/), { target: { value: "P01;4;Q1\n;2;Q1" } });
  fireEvent.click(screen.getByRole("button", { name: "Rapprocher portes et quincaillerie" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "Nomenclature, ligne 1 · P01 · vantaux « 4 » : 1 ou 2 attendu ; Nomenclature, ligne 2 · repère manquant.",
  );
});

it("says why a file is refused, and when no heading of the sheet was recognised", async () => {
  render(<DoorScheduleReview marks={["P01"]} source="Plan.pdf" />);
  pick(/^Nomenclature des portes/, fileOf("plan.pdf", "%PDF-1.7"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "plan.pdf · Choisissez un fichier CSV ou Excel (.csv, .tsv, .xlsx, .xls).",
  );
  pick(/^Nomenclature des portes/, fileOf("portes.csv", "P01;2;Q1"));
  expect(await screen.findByText("Aucun en-tête reconnu : colonnes lues dans l’ordre repère, vantaux, ensemble, quantité."))
    .toBeTruthy();
  expect(screen.getByText("Aucun écart : chaque repère du plan figure dans la nomenclature, et inversement.")).toBeTruthy();
});
