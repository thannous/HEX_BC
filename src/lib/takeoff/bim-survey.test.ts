import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { bimSurveyDocumentId, bimSurveyEntryNote, bimSurveyUnitFromHeading, daluxSurveyUrl, makeBimSurveyCsv,
  readBimSurveySheet, totalBimSurvey } from "./bim-survey";
import { readIfc } from "@/lib/cad/ifc";
import { networksIfc } from "@/lib/cad/ifc.test-utils";
import { ifcQuantitiesCsv } from "@/lib/cad/ifc-quantities";
import { surveyCsv } from "@/lib/cad/survey";
import { readItemTemplateFile } from "./item-template-file-read";

async function sheetFrom(csv: string, unit: string | null, headingRow?: number) {
  const file = new File([csv], "Relevé fictif.csv", { type: "text/csv" });
  const content = await readItemTemplateFile(file);
  if (!("kind" in content) || content.kind !== "sheets") throw new Error("Expected a sheet");
  const { sheet } = content;
  const data = readBimSurveySheet(sheet, unit, headingRow);
  const columns = { quantity: data.quantity, unit: data.unit, label: data.label,
    fixedUnit: bimSurveyUnitFromHeading(data.headings[data.quantity] ?? "") };
  return { data, sheet, columns };
}

describe("BIM survey quantities", () => {
  it("keeps row numbers, original source properties and the exact sum of decimal quantities", async () => {
    const { data, sheet, columns } = await sheetFrom([
      "Plomberie — relevé fictif", "", "Désignation;Fichier;GlobalId;Niveau;Réseau;DN;Quantité;Unité;Mode de relevé",
      "Tuyau;fictif.ifc;guid01;RDC;EFS;25;12,000001;m;Propriété BIM", "",
      "Tuyau;fictif.ifc;guid02;RDC;EFS;25;0,2;ml;Mesure 3D", "Total;;;;;;12,2;m;",
    ].join("\n"), "ml");
    expect(data.rows.map(row => row.number)).toEqual([4, 6, 7]);
    const rows = data.rows.slice(0, 2);
    expect(totalBimSurvey(rows, columns, "ml")).toEqual({ quantity: 12.200001, unit: "ml" });
    expect(totalBimSurvey(data.rows, columns, "ml")).toEqual({ error: "row" });
    const csv = makeBimSurveyCsv({ source: sheet.name, sheet: sheet.name, heading: data.headings[columns.quantity],
      headings: data.headings, rows, columns, view: "https://node1.build.dalux.com/client/fictif" });
    expect(csv).toContain(";4;Quantité;12,000001;m;https://node1.build.dalux.com/client/fictif;Tuyau;fictif.ifc;guid01;RDC;EFS;25;12,000001;m;Propriété BIM");
    expect(csv).not.toContain("Total;;;;;;");
  });

  it("only imports the quantities of the retained IFC networks, even for pipes of the same type", async () => {
    const model = await readIfc(networksIfc());
    const csv = ifcQuantitiesCsv(model, { storey: null, shown: [], networks: model.networks!.items.map(item => item.abbreviation === "JAR") });
    for (const unit of ["m", "u"]) {
      const { data, columns } = await sheetFrom(csv, unit);
      expect(data.rows).toHaveLength(1);
      expect(data.rows[0].cells).toContain("Eau froide du jardin");
      expect(totalBimSurvey(data.rows, columns, unit)).toEqual({ quantity: 1, unit });
    }
  });

  it("préserve les fractions de millimètre à l’export avant de cumuler les réseaux", async () => {
    const model = await readIfc(networksIfc());
    const row = model.rows[0];
    model.rows = Array.from({ length: 40 }, () => ({ ...row, length: 1.2345 }));
    const csv = ifcQuantitiesCsv(model, { storey: null, shown: [] });
    const { data, columns } = await sheetFrom(csv, "m");
    expect(totalBimSurvey(data.rows, columns, "m")).toEqual({ quantity: 49.38, unit: "m" });
  });

  it("takes the length column of an IFC quantity export for a line measured in metres", async () => {
    const { data, columns } = await sheetFrom("Classe IFC;Type;Niveau;Nombre;Longueur (m);Surface (m²)\r\nIfcPipeSegment;Tube;RDC;2;6,5;\r\n", "m");
    expect(data.headings[columns.quantity]).toBe("Longueur (m)");
    expect(totalBimSurvey(data.rows, columns, "m")).toEqual({ quantity: 6.5, unit: "m" });
    expect(totalBimSurvey(data.rows, columns, "u")).toEqual({ error: "unit" });
  });

  it("reads native Excel decimals and leaves the original display of identifiers intact", async () => {
    const workbook = XLSX.utils.book_new();
    const input = XLSX.utils.aoa_to_sheet([["ID objet", "Longueur (m)"], [12, 1.234]]);
    input.A2.z = "0000";
    XLSX.utils.book_append_sheet(workbook, input, "Réseaux fictifs");
    const file = new File([XLSX.write(workbook, { bookType: "xlsx", type: "array" })], "Relevé fictif.xlsx");
    const content = await readItemTemplateFile(file);
    if (!("kind" in content) || content.kind !== "sheets") throw new Error("Expected a sheet");
    const data = readBimSurveySheet(content.sheet, "m");
    expect(data.rows[0].cells[0]).toBe("0012");
    expect(totalBimSurvey(data.rows, { quantity: data.quantity, unit: -1, fixedUnit: "m", label: data.label }, "m"))
      .toEqual({ quantity: 1.234, unit: "m" });
  });

  it("refuses repeated IFC objects and keeps Revit object IDs scoped to their file", async () => {
    const { data, columns } = await sheetFrom("GlobalId;ID objet;Fichier;Quantité;Unité\na;;A.ifc;1;u\na;;B.ifc;1;u\n;02;A.rvt;1;u\n;02;B.rvt;1;u", "u");
    expect(totalBimSurvey(data.rows.slice(0, 2), columns, "u")).toEqual({ error: "duplicate" });
    expect(totalBimSurvey(data.rows.slice(2), columns, "u")).toEqual({ quantity: 2, unit: "u" });
  });

  it("accepts a user-selected header and treats formula-like source cells as text in the evidence", async () => {
    const { data, columns, sheet } = await sheetFrom("Relevé;1\nRepère;Nombre\n  =somme(2);3", "u", 1);
    expect(totalBimSurvey(data.rows, columns, "u")).toEqual({ quantity: 3, unit: "u" });
    expect(makeBimSurveyCsv({ source: sheet.name, sheet: sheet.name, heading: "Nombre", headings: data.headings,
      rows: data.rows, columns, view: null })).toContain(";3;u;;'=somme(2);3");
  });

  it("reads back the names of the surveys the application exports, and its own evidence", async () => {
    const model = await readIfc(networksIfc());
    model.rows = [{ ...model.rows[0], type: " -Tube; 1" }];
    const exports = [
      { csv: surveyCsv({ objects: [{ name: "\u200b+Vanne", kind: "object", nature: "-Robinet", count: 3 }], runs: [] }), names: ["\u200b+Vanne", "-Robinet"], cells: "'\u200b+Vanne;'-Robinet;" },
      { csv: ifcQuantitiesCsv(model, { storey: null, shown: [] }), names: ["-Tube; 1"], cells: ";\"' -Tube; 1\";" },
    ];
    for (const { csv, names, cells } of exports) {
      expect(csv).toContain(cells);
      const { data, columns, sheet } = await sheetFrom(csv, "u");
      expect(data.rows[0].cells.map(cell => cell.trim())).toEqual(expect.arrayContaining(names));
      const evidence = makeBimSurveyCsv({ source: sheet.name, sheet: sheet.name, heading: "Quantité", headings: data.headings, rows: data.rows, columns, view: null });
      const again = await sheetFrom(evidence, "u");
      expect(again.data.rows[0].cells.slice(7)).toEqual(data.rows[0].cells.map(cell => cell.trim()));
    }
  });

  it("keeps a source number as a number in the evidence, beside the source texts", async () => {
    const { data, columns, sheet } = await sheetFrom("Désignation;Altitude;Nombre\n\u200b-Tube;-3,50;2", "u");
    expect(makeBimSurveyCsv({ source: sheet.name, sheet: sheet.name, heading: "Nombre", headings: data.headings,
      rows: data.rows, columns, view: null })).toContain(";2;u;;'\u200b-Tube;-3,50;2\r\n");
  });

  it("keeps safe Dalux URLs and only turns a dossier UUID into an evidence reference", () => {
    const document = "a0e44a57-c96d-4c87-9d62-db4d604dc5d0";
    expect(bimSurveyDocumentId(bimSurveyEntryNote(document))).toBe(document);
    expect(bimSurveyEntryNote("../fichier")).toBeNull();
    expect(bimSurveyDocumentId("Relevé BIM · https://exemple.test")).toBeNull();
    expect(daluxSurveyUrl("https://node1.build.dalux.com/client/fictif?view=a#3d")).toBe("https://node1.build.dalux.com/client/fictif?view=a#3d");
    for (const url of ["javascript:alert(1)", "http://dalux.com/", "https://dalux.com.exemple.test/", "https://a:b@dalux.com/"]) {
      expect(daluxSurveyUrl(url)).toBeNull();
    }
  });
});
