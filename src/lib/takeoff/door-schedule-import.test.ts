import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import {
  DOOR_TABLE_FILE_MAX_BYTES, doorReconciliationCsv, doorTableMatrix, doorTableText, readDoorScheduleRows, readDoorTableFile,
  readHardwareSetRows, reconcileDoorSchedule, type DoorScheduleEntry, type HardwareSetEntry,
} from "./door-schedule-import";

const matrixOf = (text: string) => {
  const read = doorTableMatrix(text);
  if ("refusal" in read) throw new Error(read.refusal);
  return read.matrix;
};
const fileOf = (name: string, bytes: Uint8Array | ArrayBuffer) => {
  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return { name, size: buffer.byteLength, arrayBuffer: async () => buffer as ArrayBuffer };
};
const workbookFile = (name: string, sheets: Record<string, (string | number)[][]>, bookType: XLSX.BookType = "xlsx") => {
  const book = XLSX.utils.book_new();
  for (const [sheet, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheet);
  return fileOf(name, XLSX.write(book, { type: "array", bookType }) as ArrayBuffer);
};
const door = (mark: string, leaves: 1 | 2, hardware: string, quantity: number | null = null, row = 1): DoorScheduleEntry =>
  ({ mark, leaves, hardware, quantity, row });
const part = (set: string, name: string, perOpening: number, perLeaf: number, row = 1): HardwareSetEntry =>
  ({ set, part: name, perOpening, perLeaf, row });
const plan = (...tags: string[]) => tags.map((tag, index) => ({ tag, reference: `INSERT-${index}` }));

describe("doorTableMatrix", () => {
  it("reads semicolons, commas and tabs, RFC 4180 quotes and a UTF-8 BOM", () => {
    expect(matrixOf("﻿Repère;Vantaux\r\nP01;2\r\n")).toEqual([["Repère", "Vantaux"], ["P01", "2"]]);
    expect(matrixOf("Q1,\"Ferme-porte, bras à glissière\",1,0\nQ1,\"Joint \"\"isophonique\"\"\",1,0")).toEqual([
      ["Q1", "Ferme-porte, bras à glissière", "1", "0"],
      ["Q1", "Joint \"isophonique\"", "1", "0"],
    ]);
    expect(matrixOf("P01\t2\tQ1\nP02\t1\t\"Q2\nbis\"")).toEqual([["P01", "2", "Q1"], ["P02", "1", "Q2\nbis"]]);
  });

  it("refuses a quote left open instead of swallowing the lines after it", () => {
    expect(doorTableMatrix("P01;2;Q1\nP02;\"1;Q2\nP03;2;Q1")).toEqual({ refusal: "Le guillemet ouvert ligne 2 n’est jamais refermé." });
  });
});

describe("readDoorScheduleRows", () => {
  it("finds French headings below a title block and reads the leaves as they are written", () => {
    const reading = readDoorScheduleRows(matrixOf([
      "Tableau des menuiseries intérieures",
      "Lot 05 · fictif",
      "Niveau;N° porte;Largeur;Nb vantaux;Quincaillerie;Qté",
      "RDC;P01;93;2 vantaux;Q1;3",
      "RDC;P02;83;1V;Q2;1",
      "R+1;P 03;93;double;q1;2,00",
      "R+1;P04;93;simple;;",
      ";;;;;",
      "Total;;;;;6",
    ].join("\n")), 1);
    expect(reading.headerRow).toBe(3);
    expect(reading.hasQuantity).toBe(true);
    expect(reading.issues).toEqual([]);
    expect(reading.entries).toEqual([
      door("P01", 2, "Q1", 3, 4), door("P02", 1, "Q2", 1, 5), door("P 03", 2, "q1", 2, 6), door("P04", 1, "", null, 7),
    ]);
  });

  it("leaves out the lines it cannot read and says which and why", () => {
    const reading = readDoorScheduleRows(matrixOf("Repère;Vantaux;Ensemble;Quantité\nP01;3;Q1;1\n;2;Q1;1\nP02;;Q1;1\nP03;1;Q1;1,5\nP04;2;Q1;1"), 1);
    expect(reading.entries.map((entry) => entry.mark)).toEqual(["P04"]);
    expect(reading.issues).toEqual([
      { row: 2, message: "P01 · vantaux « 3 » : 1 ou 2 attendu" },
      { row: 3, message: "repère manquant" },
      { row: 4, message: "P02 · nombre de vantaux manquant" },
      { row: 5, message: "P03 · quantité « 1,5 » : nombre entier attendu" },
    ]);
  });

  it("reads pasted cells without headings in the example's order", () => {
    expect(readDoorScheduleRows(matrixOf("P01;2;Q1"))).toEqual({
      entries: [door("P01", 2, "Q1", null, 1)], issues: [], headerRow: null, hasQuantity: false,
    });
  });

  it("passes over a heading repeated on each printed page", () => {
    const reading = readDoorScheduleRows(matrixOf("Repère;Vantaux;Ensemble\nP01;1;Q1\nRepère;Vantaux;Ensemble\nP02;2;Q1"));
    expect(reading.entries.map((entry) => entry.mark)).toEqual(["P01", "P02"]);
    expect(reading.issues).toEqual([]);
  });
});

describe("readHardwareSetRows", () => {
  it("gives a set's code to the lines under it, as a merged cell or a heading line writes it", () => {
    const reading = readHardwareSetRows(matrixOf([
      "Ensemble;Désignation;Qté par porte;Qté par vantail",
      "Q1 · porte simple;;;",
      ";Paumelle 140;0;3",
      ";Serrure à larder;1;",
      "Q2;Paumelle 140;0;3",
      ";Ferme-porte;1 u;0",
    ].join("\n")));
    expect(reading.issues).toEqual([]);
    expect(reading.entries).toEqual([
      part("Q1 · porte simple", "Paumelle 140", 0, 3, 3), part("Q1 · porte simple", "Serrure à larder", 1, 0, 4),
      part("Q2", "Paumelle 140", 0, 3, 5), part("Q2", "Ferme-porte", 1, 0, 6),
    ]);
  });

  it("reads a single quantity column as a quantity per opening", () => {
    const reading = readHardwareSetRows(matrixOf("Code ensemble;Article;Quantité\nQ3;Butée de porte;1"));
    expect(reading.headerRow).toBe(1);
    expect(reading.entries).toEqual([part("Q3", "Butée de porte", 1, 0, 2)]);
  });

  it("leaves out a line without article, without set or without any whole quantity", () => {
    const reading = readHardwareSetRows(matrixOf("Ensemble;Article;Par ouverture;Par vantail\n;Béquille;1;0\nQ1;;1;0\nQ1;Joint;2,5 ml;\nQ1;Cylindre;0;0"));
    expect(reading.entries).toEqual([]);
    expect(reading.issues).toEqual([
      { row: 2, message: "Béquille · ensemble manquant" },
      { row: 3, message: "Q1 · article manquant" },
      { row: 4, message: "Q1 · Joint · quantité « 2,5 ml » : nombre entier attendu" },
      { row: 5, message: "Q1 · Cylindre · aucune quantité par ouverture ni par vantail" },
    ]);
  });
});

describe("readDoorTableFile", () => {
  it("reads a CSV in UTF-8 with its BOM, or in Windows-1252 as a French Excel saves it", async () => {
    const utf8 = new TextEncoder().encode("﻿Repère;Vantaux;Ensemble\nP01;2;Q1\n");
    const utf8Read = await readDoorTableFile(fileOf("portes.csv", utf8), "schedule");
    expect(utf8Read).toMatchObject({ kind: "schedule", sheet: null, reading: { headerRow: 1, entries: [door("P01", 2, "Q1", null, 2)] } });
    // « Repère;Vantaux;Ensemble\nPé1;1;Q1 » with « è » and « é » as single Windows-1252 bytes.
    const latin = new Uint8Array([...Array.from("Rep"), 0xe8, ...Array.from("re;Vantaux;Ensemble\nP"), 0xe9, ...Array.from("1;1;Q1")]
      .map((c) => (typeof c === "number" ? c : c.charCodeAt(0))));
    expect(await readDoorTableFile(fileOf("portes.csv", latin), "schedule"))
      .toMatchObject({ reading: { headerRow: 1, entries: [{ mark: "Pé1", leaves: 1 }] } });
  });

  it("picks, in one workbook, the sheet that holds the asked table", async () => {
    const file = workbookFile("menuiseries.xlsx", {
      Notes: [["Affaire fictive"], ["Indice B"]],
      Portes: [["Nomenclature des portes"], [], ["Repère", "Type", "Vantaux", "Ensemble"], ["P01", "BP 93", 2, "Q1"], ["P02", "BP 83", 1, "Q2"]],
      Quincaillerie: [["Ensemble", "Article", "Par ouverture", "Par vantail"], ["Q1", "Paumelle", 0, 3], ["Q2", "Serrure", 1, 0]],
    });
    const schedule = await readDoorTableFile(file, "schedule");
    expect(schedule).toMatchObject({ kind: "schedule", sheet: "Portes", reading: { headerRow: 3, issues: [] } });
    expect(schedule.kind === "schedule" && schedule.reading.entries).toEqual([door("P01", 2, "Q1", null, 4), door("P02", 1, "Q2", null, 5)]);
    const hardware = await readDoorTableFile(file, "hardware");
    expect(hardware).toMatchObject({ kind: "hardware", sheet: "Quincaillerie",
      reading: { headerRow: 1, entries: [part("Q1", "Paumelle", 0, 3, 2), part("Q2", "Serrure", 1, 0, 3)] } });
  });

  it("reads a legacy .xls workbook", async () => {
    const file = workbookFile("portes.xls", { Feuil1: [["Repère", "Nombre de vantaux", "Ensemble"], ["P07", 1, "Q4"]] }, "biff8");
    expect(await readDoorTableFile(file, "schedule")).toMatchObject({ sheet: "Feuil1", reading: { entries: [door("P07", 1, "Q4", null, 2)] } });
  });

  it("refuses another kind of file, a file too heavy and a file without lines", async () => {
    expect(await readDoorTableFile(fileOf("plan.pdf", new Uint8Array([37, 80, 68, 70])), "schedule"))
      .toEqual({ refusal: "Choisissez un fichier CSV ou Excel (.csv, .tsv, .xlsx, .xls)." });
    expect(await readDoorTableFile({ name: "portes.csv", size: DOOR_TABLE_FILE_MAX_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) }, "schedule"))
      .toEqual({ refusal: "Le fichier dépasse 5 Mo." });
    expect(await readDoorTableFile(fileOf("vide.csv", new TextEncoder().encode(";;\n\n")), "hardware"))
      .toEqual({ refusal: "Le fichier ne contient aucune ligne." });
    expect(await readDoorTableFile(fileOf("faux.xlsx", new TextEncoder().encode("PK\u0003\u0004 pas un classeur")), "schedule"))
      .toEqual({ refusal: "Le classeur est illisible. Enregistrez-le de nouveau en .xlsx ou en .csv." });
  });
});

describe("doorTableText", () => {
  it("writes the lines read as cells that read back the same", () => {
    const schedule = readDoorScheduleRows(matrixOf("Repère;Vantaux;Ensemble;Qté\nP01;double;Q1;2\n\"P;02\";1;Q2;1"));
    const text = doorTableText({ kind: "schedule", reading: schedule });
    expect(text).toBe("Repère;Vantaux;Ensemble;Quantité\nP01;2;Q1;2\n\"P;02\";1;Q2;1");
    expect(readDoorScheduleRows(matrixOf(text)).entries).toEqual(schedule.entries);
    const sets = readHardwareSetRows(matrixOf("Q1;\"Ferme-porte, bras\";1;0"));
    expect(doorTableText({ kind: "hardware", reading: sets })).toBe("Ensemble;Article;Par ouverture;Par vantail\nQ1;\"Ferme-porte, bras\";1;0");
  });
});

describe("reconcileDoorSchedule", () => {
  it("counts one opening, two leaves and leaf-specific hinges per double door", () => {
    expect(reconcileDoorSchedule(plan("P02"), [door("P02", 2, "Q1")], [part("Q1", "Paumelle", 0, 3)])).toMatchObject({
      openings: 1, matched: 1, leaves: 2, parts: [{ part: "Paumelle", quantity: 6 }], review: [],
      missingFromSchedule: [], missingFromPlan: [], inconsistencies: [],
    });
  });

  it("adds each article over every opening of the plan and the sets that share it", () => {
    const result = reconcileDoorSchedule(plan("P01", "P01", "p 02", "P10"),
      [door("P01", 2, "Q1"), door("P02", 1, "q2"), door("P10", 1, "Q2")],
      [part("Q1", "Paumelle", 0, 3), part("Q1", "Serrure", 1, 0), part("Q2", "paumelle", 0, 3), part("Q2", "Serrure", 1, 0)]);
    expect(result).toMatchObject({ openings: 4, matched: 4, leaves: 6, review: [] });
    expect(result.parts).toEqual([{ part: "Paumelle", quantity: 18 }, { part: "Serrure", quantity: 4 }]);
    expect(result.marks.map((line) => [line.mark, line.plan, line.references])).toEqual([
      ["P01", 2, ["INSERT-0", "INSERT-1"]], ["p 02", 1, ["INSERT-2"]], ["P10", 1, ["INSERT-3"]],
    ]);
  });

  it("says which repères of the plan the schedule lacks, and which of the schedule the plan lacks", () => {
    const result = reconcileDoorSchedule(plan("P01", "P09", "P09"),
      [door("P01", 1, "Q1", null, 2), door("P03", 2, "Q1", null, 3), door("P04", 1, "Q1", 0, 4)], [part("Q1", "Béquille", 1, 0)]);
    expect(result.missingFromSchedule.map((line) => [line.mark, line.plan])).toEqual([["P09", 2]]);
    expect(result.missingFromPlan.map((line) => [line.mark, line.rows])).toEqual([["P03", [3]]]);
    expect(result).toMatchObject({ matched: 1, leaves: 1, parts: [{ part: "Béquille", quantity: 1 }] });
    expect(result.review).toEqual(["P03 · non repéré sur le plan", "P09 · absent de la nomenclature"]);
  });

  it("does not count a repère whose lines contradict each other, and checks the schedule's quantity against the plan", () => {
    const result = reconcileDoorSchedule(plan("P01", "P02", "P03", "P03", "P04"),
      [door("P01", 1, "Q1"), door("P01", 2, "Q1"), door("P02", 1, "Q1"), door("P02", 1, "Q2"), door("P03", 1, "Q1", 3),
        door("P04", 1, "Q9"), door("P04", 1, "")],
      [part("Q1", "Paumelle", 0, 3), part("Q2", "Paumelle", 0, 4)]);
    expect(result.inconsistencies.map((line) => [line.mark, line.issues])).toEqual([
      ["P01", ["vantaux contradictoires (1 et 2)"]],
      ["P02", ["ensembles contradictoires (Q1, Q2)"]],
      ["P03", ["3 en nomenclature, 2 sur le plan"]],
      ["P04", ["ensemble « Q9 » absent des ensembles"]],
    ]);
    expect(result).toMatchObject({ openings: 5, matched: 3, leaves: 3, parts: [{ part: "Paumelle", quantity: 6 }] });
  });

  it("reconciles the repères alone when no hardware set is given", () => {
    const result = reconcileDoorSchedule(plan("P01"), [door("P01", 2, "")], []);
    expect(result).toMatchObject({ matched: 1, leaves: 2, parts: [], review: [] });
  });

  it("asks for a set when the hardware sets are given but the schedule names none for a repère", () => {
    expect(reconcileDoorSchedule(plan("P01"), [door("P01", 2, "")], [part("Q1", "Paumelle", 0, 3)]).review)
      .toEqual(["P01 · ensemble de quincaillerie non renseigné"]);
  });
});

describe("doorReconciliationCsv", () => {
  it("exports the summary for Excel and keeps every text cell inert", () => {
    const result = reconcileDoorSchedule(plan("=HYPERLINK(\"x\")", "P01"),
      [door("P01", 1, "+Q1"), door("@P05", 1, "+Q1")], [part("+Q1", "-Paumelle; inox", 0, 3)]);
    const csv = doorReconciliationCsv(result, "=Plan RDC.pdf");
    expect(csv.startsWith("﻿Source;'=Plan RDC.pdf\r\n")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toContain("Article;Quantité");
    expect(lines).toContain("\"'-Paumelle; inox\";3");
    expect(lines).toContain("Repère;Ouvertures sur le plan;Quantité en nomenclature;Vantaux;Ensemble;Écart");
    expect(lines).toContain("\"'=HYPERLINK(\"\"x\"\")\";1;;;;absent de la nomenclature");
    expect(lines).toContain("'@P05;0;;1;'+Q1;non repéré sur le plan");
    expect(lines).toContain("P01;1;;1;'+Q1;");
    expect(lines.filter((line) => /(^|;)"?[=+\-@]/.test(line))).toEqual([]);
  });
});
