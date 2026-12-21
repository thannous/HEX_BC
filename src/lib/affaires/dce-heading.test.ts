import { expect, it } from "vitest";
import type { PdfRenderedPage } from "@/lib/pdf/page-render-server";
import { identify, buildTriage, propose } from "./dce-triage";
import { pdfHeading, textHeading, workbookHeading, withHeading } from "./dce-heading";

function page(corner: string, top = "", n = 1): PdfRenderedPage {
  return { page: n, text: [top, corner].join("\n"), regionText: corner, alternateRegionText: top,
    textTruncated: false, image: null, imageIssue: null, droppedImages: 0, renderMs: 1, failed: false };
}

it.each([
  "web: www.example.org", "https://example.org/plans?a=1", "Site internet : example.org",
  "example.org", "web: plans.example.io", "web: example.archi", "web: www.example.org |",
  "web: www.example.org Tel : 01 00 00 00 00",
  "contact@example.org", "Courriel : agence+plans@example.org", "Tél. : +33 (0)1 00 00 00 00",
  "Fax : 01.00.00.00.00", "01 00 00 00 00", "Tel: 01 00 00 00 00 | mail: plans@example.org",
])("ignore la coordonnée isolée « %s » avant de choisir le titre", contact => {
  const field = "Titre du plan : " + contact;
  expect(textHeading(field)).toBeUndefined();
  const stamp = "N° plan : PLB-101\nIndice : B\n" + field;
  expect(pdfHeading([page(stamp)], 1)).toMatchObject({ number: "PLB-101", revision: "B", title: undefined });
  expect(pdfHeading([page(stamp + "\nPlan de distribution niveau 01")], 1)?.title)
    .toBe("Plan de distribution niveau 01");
  expect(pdfHeading([page(stamp, "Titre : Eau froide niveau 01")], 1)?.title).toBe("Eau froide niveau 01");
});

it.each([
  "Plan de distribution niveau 01 · plans@example.org", "web: www.example.org | Plan général niveau 02",
  "C.C.T.P.", "N01.CVC", "RDC.ECS", "RDC.EU", "R-1.VMC", "Plan réseau téléphonique",
])("conserve le titre utile « %s » même avec une coordonnée", title => {
  expect(pdfHeading([page("Titre : " + title)], 1)?.title).toBe(title);
});

it("retient la source, le titre et les repères explicites d’une seconde page", () => {
  const block = "Drawing title: Water Services Schematic\nDrawing No: WS-123\nRevision: P02\nLevel: 04\nBuilding: B";
  const result = pdfHeading([page(""), page(block, "", 2)], 3);
  expect(result).toMatchObject({ title: "Water Services Schematic", source: "Cartouche", page: 2,
    number: "WS-123", revision: "P02", level: "04" });
  expect(withHeading("opaque.pdf", identify("opaque.pdf"), result)).toMatchObject({ found: ["Plomberie"] });
});

it("ignore les renvois, les champs contradictoires, les scans et le corps du document", () => {
  for (const [corner, top] of [
    ["", ""], ["Voir synoptique", "Sommaire\nCCTP"], ["Titre : plan A\nTitre : plan B", ""],
    ["N° plan : AB-100", "N° plan : AB-101"], ["", "Voir CCTP du lot 10"],
    ["Liste des plans\nN° plan : AB-200", ""],
  ]) expect(pdfHeading([page(corner, top)], 1)).toBeUndefined();
  expect(textHeading("Enregistrement\n".repeat(12) + "Titre : CCTP")).toBeUndefined();
  expect(textHeading("Voir le CCTP en annexe")).toBeUndefined();
  expect(textHeading("Note technique\nCCTP : réseaux extérieurs. Le périmètre est indicatif.")).toBeUndefined();
  expect(textHeading("B.P.U. - Lot 21")).toMatchObject({ title: "B.P.U. - Lot 21" });
  expect(pdfHeading([page("", "CCTP - Lot 21")], 12)).toMatchObject({ source: "En-tête", title: "CCTP - Lot 21" });
});

it("demande de vérifier une contradiction entre cartouche et lot du dossier", () => {
  const path = "Lot 21 Plomberie/AB-100.pdf";
  const result = withHeading(path, identify(path, "texte"), pdfHeading([page("Titre : Plan général ventilation")], 1));
  const { rows } = buildTriage([{ path, size: 12, parts: ["0".repeat(64)] }], [result]);
  expect(result).toMatchObject({ number: "21", heading: { conflict: true } });
  expect(propose(rows[0], ["Lot 21 · Plomberie"])[0]).toBe("review");
});

it("ne prend que les en-têtes des feuilles visibles et cite l’onglet", () => {
  const base = { truncated: false, uncached: false, rows: [] };
  const result = workbookHeading([
    { ...base, state: "hidden", name: "CCTP" },
    { ...base, state: "read", name: "Notes" },
    { ...base, state: "read", name: "Cadre", rows: [{ number: 2, cells: { A: "DPGF", B: "Lot 12" } }] },
  ]);
  expect(result).toEqual({ source: "Feuille", sheet: "Cadre", title: "DPGF Lot 12" });
});
