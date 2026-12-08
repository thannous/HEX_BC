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
type Sheet = XLSX.WorkSheet | (string | number)[][];
const workbookFile = (name: string, sheets: Record<string, Sheet>, bookType: XLSX.BookType = "xlsx") => {
  const book = XLSX.utils.book_new();
  for (const [sheet, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(book, Array.isArray(rows) ? XLSX.utils.aoa_to_sheet(rows) : rows, sheet);
  }
  return fileOf(name, XLSX.write(book, { type: "array", bookType }) as ArrayBuffer);
};
const door = (mark: string, leaves: 1 | 2, hardware: string, quantity: number | null = null, row = 1): DoorScheduleEntry =>
  ({ mark, leaves, hardware, quantity, row });
const part = (set: string, name: string, perOpening: number, perLeaf: number, row = 1, reference = ""): HardwareSetEntry =>
  ({ set, part: name, reference, perOpening, perLeaf, row });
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

  it("refuses a quote left open, or a table past its bounds, instead of reading it in part", () => {
    expect(doorTableMatrix("P01;2;Q1\nP02;\"1;Q2\nP03;2;Q1")).toEqual({ refusal: "Le guillemet ouvert ligne 2 n’est jamais refermé." });
    expect(doorTableMatrix("P01;2;Q1\nP02;2;Q1\nP03;2;Q1", 2)).toEqual({ refusal: "Le tableau dépasse 5 000 lignes. Scindez-le avant de l’importer." });
    expect(doorTableMatrix(`${"x;".repeat(256)}Quantité\n`))
      .toEqual({ refusal: "Le tableau dépasse 256 colonnes. Retirez les colonnes inutiles avant de l’importer." });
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
    expect(reading).toMatchObject({ headerRow: 3, hasQuantity: true, issues: [],
      columns: ["repère « N° porte »", "vantaux « Nb vantaux »", "ensemble « Quincaillerie »", "quantité « Qté »"] });
    expect(reading.entries).toEqual([
      door("P01", 2, "Q1", 3, 4), door("P02", 1, "Q2", 1, 5), door("P 03", 2, "q1", 2, 6), door("P04", 1, "", null, 7),
    ]);
  });

  it("prefers the count of leaves and of doors to looser headings that come first", () => {
    const reading = readDoorScheduleRows(matrixOf("Repère;Vantail principal;Nb de vantaux;Nb de clés;Qté de portes;Ensemble\nP01;1;2;1;4;Q1"));
    expect(reading.columns).toEqual(["repère « Repère »", "vantaux « Nb de vantaux »", "quantité « Qté de portes »", "ensemble « Ensemble »"]);
    expect(reading.entries).toEqual([door("P01", 2, "Q1", 4, 2)]);
    const coded = readDoorScheduleRows(matrixOf("Code local;Repère;Vantaux;Ensemble\nL12;P01;1;Q1"));
    expect(coded.columns).toEqual(["repère « Repère »", "vantaux « Vantaux »", "ensemble « Ensemble »"]);
    expect(coded.entries).toEqual([door("P01", 1, "Q1", null, 2)]);
  });

  it("does not take a data line for a second row of headings", () => {
    const reading = readDoorScheduleRows(matrixOf("Repère;Vantaux;Observations\nP01;1;Ensemble fourni par le lot 08"));
    expect(reading).toMatchObject({ headerRow: 1, entries: [door("P01", 1, "", null, 2)], issues: [] });
  });

  it("leaves out the lines it cannot read and says which and why", () => {
    const reading = readDoorScheduleRows(matrixOf("Repère;Vantaux;Ensemble;Quantité\nP01;3;Q1;1\n;2;Q1;1\nP02;;Q1;1\nP03;1;Q1;1,5\nP04;2;Q1;1"), 1);
    expect(reading.entries.map((entry) => entry.mark)).toEqual(["P04"]);
    expect(reading.issues).toEqual([
      { row: 2, key: "P01", message: "vantaux « 3 » : 1 ou 2 attendu" },
      { row: 3, message: "repère manquant" },
      { row: 4, key: "P02", message: "nombre de vantaux manquant" },
      { row: 5, key: "P03", message: "quantité « 1,5 » : nombre entier attendu" },
    ]);
    expect(readDoorScheduleRows(matrixOf("Repère;Vantaux;Ensemble\nP01;-1;Q1\nP02;−2;Q1")).issues).toEqual([
      { row: 2, key: "P01", message: "vantaux « -1 » : 1 ou 2 attendu" },
      { row: 3, key: "P02", message: "vantaux « −2 » : 1 ou 2 attendu" },
    ]);
  });

  it("reads pasted cells without headings in the example's order", () => {
    expect(readDoorScheduleRows(matrixOf("P01;2;Q1"))).toEqual({
      entries: [door("P01", 2, "Q1", null, 1)], issues: [], headerRow: null, columns: [], hasQuantity: false,
    });
  });

  it("passes over a heading repeated on each printed page, and names a line found above the headings", () => {
    const reading = readDoorScheduleRows(matrixOf("P00;1;Q1\nRepère;Vantaux;Ensemble\nP01;1;Q1\nRepère;Vantaux;Ensemble\nP02;2;Q1"), 1, undefined, "saisie");
    expect(reading.entries.map((entry) => entry.mark)).toEqual(["P01", "P02"]);
    expect(reading.issues).toEqual([{ row: 1, key: "P00", where: "saisie", message: "au-dessus de la ligne d’en-têtes, non lue" }]);
    const trailing = readDoorScheduleRows(matrixOf("P01;4;Q1\nP09;4;Q1\nRepère;Vantaux;Ensemble\nP01;1;Q1\nRepère;Vantaux;Ensemble;\nP02;2;Q1"));
    expect(trailing.entries.map((entry) => entry.mark)).toEqual(["P01", "P02"]);
    // A line above the headings that fails to read is named when its repère is read below: P09 is no repère of the table.
    expect(trailing.issues).toEqual([{ row: 1, key: "P01", message: "au-dessus de la ligne d’en-têtes, non lue (vantaux « 4 » : 1 ou 2 attendu)" }]);
  });
});

describe("readHardwareSetRows", () => {
  it("gives a set's code to the lines under it, up to a blank line or a total", () => {
    const reading = readHardwareSetRows(matrixOf([
      "Ensemble;Désignation;Qté par porte;Qté par vantail",
      "Q1 · porte simple;;;",
      ";Paumelle 140;0;3",
      ";Serrure à larder;1;",
      "Q2;Paumelle 140;0;3",
      ";Ferme-porte;1 u;0",
      ";;;",
      "Total;;;",
      ";Butée;1;0",
    ].join("\n")));
    expect(reading.entries).toEqual([
      part("Q1 · porte simple", "Paumelle 140", 0, 3, 3), part("Q1 · porte simple", "Serrure à larder", 1, 0, 4),
      part("Q2", "Paumelle 140", 0, 3, 5), part("Q2", "Ferme-porte", 1, 0, 6),
    ]);
    expect(reading.issues).toEqual([{ row: 9, message: "Butée · ensemble manquant" }]);
  });

  it("reads headings written on two rows, and abbreviated ones", () => {
    const twoRows = readHardwareSetRows(matrixOf("Ensemble;Article;Quantité;\n;;par porte;par vantail\nQ1;Paumelle;0;3"));
    expect(twoRows).toMatchObject({ headerRow: 1, entries: [part("Q1", "Paumelle", 0, 3, 3)], issues: [] });
    const short = readHardwareSetRows(matrixOf("Ens.;Article;Qté/ouv.;Qté/vtl\nQ1;Serrure;1;0\nQ1;Paumelle;0;3"));
    expect(short.entries).toEqual([part("Q1", "Serrure", 1, 0, 2), part("Q1", "Paumelle", 0, 3, 3)]);
    const wider = readHardwareSetRows(matrixOf("Ensemble;Article;Quantité\n;;par porte;par vantail\nQ1;Paumelle;0;3"));
    expect(wider).toMatchObject({ headerRow: 1, entries: [part("Q1", "Paumelle", 0, 3, 3)], issues: [] });
  });

  it("keeps an article's reference and reads a single quantity column per opening", () => {
    const reading = readHardwareSetRows(matrixOf("Code ensemble;Référence;Article;Quantité\nQ3;BT-12;Butée de porte;1\nQ3;CR-9;;1"));
    expect(reading.columns).toEqual(["ensemble « Code ensemble »", "référence « Référence »", "article « Article »", "par ouverture « Quantité »"]);
    expect(reading.entries).toEqual([part("Q3", "Butée de porte", 1, 0, 2, "BT-12"), part("Q3", "CR-9", 1, 0, 3, "CR-9")]);
  });

  it("leaves out a line without article, without set or without any whole quantity", () => {
    const reading = readHardwareSetRows(matrixOf("Ensemble;Article;Par ouverture;Par vantail\n;Béquille;1;0\nQ1;;1;0\nQ1;Joint;2,5 ml;\nQ1;Cylindre;0;0"));
    expect(reading.entries).toEqual([]);
    expect(reading.issues).toEqual([
      { row: 2, message: "Béquille · ensemble manquant" },
      { row: 3, key: "Q1", message: "article manquant" },
      { row: 4, key: "Q1", message: "Joint · quantité « 2,5 ml » : nombre entier attendu" },
      { row: 5, key: "Q1", message: "Cylindre · aucune quantité par ouverture ni par vantail" },
    ]);
  });
});

describe("readDoorTableFile", () => {
  it("reads a CSV in UTF-8 with its BOM, in UTF-16 as Excel's Unicode text, or in Windows-1252", async () => {
    const utf8 = new TextEncoder().encode("﻿Repère;Vantaux;Ensemble\nP01;2;Q1\n");
    expect(await readDoorTableFile(fileOf("portes.csv", utf8), "schedule")).toMatchObject({
      kind: "schedule", sources: [{ sheet: null, headerRow: 1, lines: 1 }], reading: { entries: [door("P01", 2, "Q1", null, 2)] },
    });
    const text = "Repère\tVantaux\tEnsemble\r\nP01\t2\tQ1\r\n";
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16.set([0xff, 0xfe]);
    for (const [index, character] of Array.from(text).entries()) utf16.set([character.charCodeAt(0) & 0xff, character.charCodeAt(0) >> 8], 2 + index * 2);
    expect(await readDoorTableFile(fileOf("portes.txt", utf16), "schedule")).toMatchObject({ reading: { entries: [door("P01", 2, "Q1", null, 2)] } });
    const latin = new Uint8Array([...Array.from("Rep"), 0xe8, ...Array.from("re;Vantaux;Ensemble\nP"), 0xe9, ...Array.from("1;1;Q1")]
      .map((c) => (typeof c === "number" ? c : c.charCodeAt(0))));
    expect(await readDoorTableFile(fileOf("portes.csv", latin), "schedule")).toMatchObject({ reading: { entries: [{ mark: "Pé1", leaves: 1 }] } });
  });

  it("reads every sheet of a workbook that holds the asked table, and passes over a sheet of headings alone", async () => {
    const file = workbookFile("menuiseries.xlsx", {
      Notes: [["Affaire fictive"], ["Indice B"]],
      Modèle: [["Repère", "Vantaux", "Ensemble"]],
      RDC: [["Nomenclature des portes"], [], ["Repère", "Type", "Vantaux", "Ensemble"], ["P01", "BP 93", 2, "Q1"]],
      "R+1": [["Repère", "Vantaux", "Ensemble"], ["P11", 1, "Q2"], ["P12", 4, "Q2"]],
      Quincaillerie: [["Ensemble", "Article", "Par ouverture", "Par vantail"], ["Q1", "Paumelle", 0, 3], ["Q2", "Serrure", 1, 0]],
    });
    expect(await readDoorTableFile(file, "schedule")).toMatchObject({
      kind: "schedule",
      sources: [{ sheet: "RDC", headerRow: 3, lines: 1 }, { sheet: "R+1", headerRow: 1, lines: 1 }],
      reading: { entries: [door("P01", 2, "Q1", null, 4), door("P11", 1, "Q2", null, 2)],
        issues: [{ row: 3, key: "P12", where: "feuille « R+1 »", message: "vantaux « 4 » : 1 ou 2 attendu" }] },
    });
    expect(await readDoorTableFile(file, "hardware")).toMatchObject({ kind: "hardware", sources: [{ sheet: "Quincaillerie" }],
      reading: { entries: [part("Q1", "Paumelle", 0, 3, 2), part("Q2", "Serrure", 1, 0, 3)] } });
  });

  it("remaps an unrecognized CSV and keeps the original row numbers for invalid entries", async () => {
    const file = fileOf("portes.csv", new TextEncoder().encode("Feuille de travail\nBattue;Ouvrage;Lot\n2;P01;Q1\n4;P02;Q2"));
    const mapping = { columns: { leaves: 0, mark: 1, hardware: 2 }, firstDataRow: 3 };
    expect(await readDoorTableFile(file, "schedule", [{ sheet: null, mapping }])).toMatchObject({
      sources: [{ sheet: null, headerRow: null, columns: ["vantaux « colonne A »", "repère « colonne B »", "ensemble « colonne C »"] }],
      reading: { entries: [door("P01", 2, "Q1", null, 3)], issues: [{ row: 4, key: "P02", where: "portes.csv" }] },
    });
    expect(await readDoorTableFile(file, "schedule", [{ sheet: null, mapping: {
      ...mapping, columns: { leaves: 1, mark: 1 },
    } }])).toHaveProperty("refusal");
  });

  it("reports data above the manual starting row without treating identical lower rows as repeated headers", async () => {
    const file = fileOf("portes.csv", new TextEncoder().encode("Repère;Vantaux;Ensemble\nP01;2;Q1\nP01;2;Q1"));
    const selection = [{ sheet: null, mapping: { columns: { mark: 0, leaves: 1, hardware: 2 }, firstDataRow: 3 } }];
    expect(await readDoorTableFile(file, "schedule", selection)).toMatchObject({
      sources: [{ headerRow: 1 }],
      reading: { entries: [door("P01", 2, "Q1", null, 3)], issues: [{ row: 2, key: "P01", where: "portes.csv",
        message: "avant la première ligne de données choisie, non lue" }] },
    });
  });

  it("uses only the selected sheet with its own mapping and names the sheet excluded on purpose", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([]);
    XLSX.utils.sheet_add_aoa(sheet, [["Lot", "Battue", "Ouvrage"], ["Q4", 2, "P04"]], { origin: "D8" });
    const file = workbookFile("portes.xlsx", { RDC: [["Repère", "Vantaux"], ["P01", 1]], Extension: sheet });
    expect(await readDoorTableFile(file, "schedule", [{ sheet: "Extension",
      mapping: { columns: { hardware: 3, leaves: 4, mark: 5 }, firstDataRow: 9 },
    }])).toMatchObject({
      sources: [{ sheet: "Extension", headerRow: null }],
      reading: {
        entries: [door("P04", 2, "Q4", null, 9)],
        issues: [{ row: 0, where: "feuille « RDC »", message: "non lue : feuille non sélectionnée" }],
      },
      choices: [{ sheet: "RDC", selected: false }, { sheet: "Extension", selected: true,
        columns: expect.arrayContaining([expect.objectContaining({ label: "D · Lot", index: 3 }),
          expect.objectContaining({ label: "E · Battue", index: 4 }), expect.objectContaining({ label: "F · Ouvrage", index: 5 })]) }],
    });
  });

  it("reads the numbers a workbook holds whatever their display, and its merged cells", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([["Ensemble", "Désignation", "Par ouverture", "Par vantail"],
      ["Q1", "Joint", 1000, 0], ["", "Paumelle", 0, 3], ["Q2", "Plinthe", 1.5, 0], ["Q3", "Ferme-porte", 1, 0], ["", "Butée", "", 0],
      ["Q4", "Ferme-porte", 1, 0], ["Q4", "Butée", "", 0]]);
    sheet.C2!.z = "#,##0";
    sheet.C4!.z = "0";
    sheet.C7!.z = ";;;";
    sheet["!merges"] = [XLSX.utils.decode_range("A2:A3"), XLSX.utils.decode_range("C5:C6"), XLSX.utils.decode_range("C7:C8")];
    const read = await readDoorTableFile(workbookFile("ensembles.xlsx", { Ensembles: sheet }), "hardware");
    const merged = "quantité par ouverture fusionnée sur plusieurs lignes : précisez-la ligne par ligne";
    expect(read).toMatchObject({ reading: {
      entries: [part("Q1", "Joint", 1000, 0, 2), part("Q1", "Paumelle", 0, 3, 3), part("Q3", "Ferme-porte", 1, 0, 5),
        part("Q4", "Ferme-porte", 1, 0, 7)],
      issues: [
        { row: 4, key: "Q2", message: "Plinthe · quantité « 1,5 » : nombre entier attendu" },
        { row: 6, key: "Q3", message: `Butée · ${merged}` },
        // The number a display hides (« ;;; ») still covers the merged range.
        { row: 8, key: "Q4", message: `Butée · ${merged}` },
      ],
    } });
  });

  it("reads a legacy .xls workbook, keeping a repère's displayed zeros", async () => {
    const sheet = XLSX.utils.aoa_to_sheet([["N° porte", "Nombre de vantaux", "Ensemble"], [7, 1, "Q4"]]);
    sheet.A2!.z = "000";
    expect(await readDoorTableFile(workbookFile("portes.xls", { Feuil1: sheet }, "biff8"), "schedule"))
      .toMatchObject({ sources: [{ sheet: "Feuil1" }], reading: { entries: [door("007", 1, "Q4", null, 2)] } });
  });

  it("refuses a sheet whose rows go past the bound, even after a blank stretch, and sheets that add up past it", async () => {
    const rows: (string | number)[][] = [["Repère", "Vantaux", "Ensemble"], ["P01", 1, "Q1"]];
    rows[5_002] = ["P02", 1, "Q1"];
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    const tooMany = { refusal: "Le tableau dépasse 5 000 lignes. Scindez-le avant de l’importer." };
    expect(await readDoorTableFile(workbookFile("long.xlsx", { Portes: sheet }), "schedule")).toEqual(tooMany);
    const level = (prefix: string) => [["Repère", "Vantaux", "Ensemble"], ...Array.from({ length: 2_600 }, (_, index) => [`${prefix}${index}`, 1, "Q1"])];
    expect(await readDoorTableFile(workbookFile("niveaux.xlsx", { RDC: level("A"), "R+1": level("B") }), "schedule")).toMatchObject(tooMany);
  });

  it("names the sheets it leaves out: past a bound, or lines under headings it does not recognise", async () => {
    const wide = XLSX.utils.aoa_to_sheet([[...Array.from({ length: 300 }, (_, index) => `C${index}`)]]);
    const read = await readDoorTableFile(workbookFile("deux.xlsx", {
      Large: wide, Portes: [["Repère", "Vantaux"], ["P01", 2]], Annexe: [["Ouvrage", "Battue", "Lot"], ["P02", 1, "Q1"]],
      Notes: [["Affaire fictive"], ["Indice B"]],
    }), "schedule");
    expect(read).toMatchObject({ sources: [{ sheet: "Portes" }], reading: { entries: [door("P01", 2, "", null, 2)], issues: [
      { row: 0, where: "feuille « Large »", message: "non lue : Le tableau dépasse 256 colonnes. Retirez les colonnes inutiles avant de l’importer." },
      { row: 0, where: "feuille « Annexe »", message: "non lue : en-têtes non reconnus" },
    ] } });
    if (!("reading" in read) || read.kind !== "schedule") throw new Error("refusé");
    const review = reconcileDoorSchedule(plan("P01"), read.reading.entries, [], { schedule: read.reading.issues }).review;
    expect(review).toEqual([
      "Nomenclature · feuille « Large » non lue : Le tableau dépasse 256 colonnes. Retirez les colonnes inutiles avant de l’importer.",
      "Nomenclature · feuille « Annexe » non lue : en-têtes non reconnus",
    ]);
    const csv = doorReconciliationCsv(reconcileDoorSchedule(plan("P01"), read.reading.entries, [], { schedule: read.reading.issues }), "Plan.pdf");
    expect(csv.split("\r\n")).toContain("Nomenclature;feuille « Annexe »;;;non lue : en-têtes non reconnus");
  });

  it("refuses another kind of file, a file too heavy, a file without lines and a damaged workbook", async () => {
    expect(await readDoorTableFile(fileOf("plan.pdf", new Uint8Array([37, 80, 68, 70])), "schedule"))
      .toEqual({ refusal: "Choisissez un fichier CSV ou Excel (.csv, .tsv, .xlsx, .xls)." });
    expect(await readDoorTableFile({ name: "portes.csv", size: DOOR_TABLE_FILE_MAX_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) }, "schedule"))
      .toEqual({ refusal: "Le fichier dépasse 5 Mo." });
    expect(await readDoorTableFile(fileOf("vide.csv", new TextEncoder().encode(";;\n\n")), "hardware"))
      .toEqual({ refusal: "Le fichier ne contient aucune ligne." });
    expect(await readDoorTableFile(fileOf("faux.xlsx", new TextEncoder().encode("PK\u0003\u0004 pas un classeur")), "schedule"))
      .toEqual({ refusal: "Le classeur est illisible. Enregistrez-le de nouveau en .xlsx ou en .csv." });
  });

  it("refuses a workbook whose archive declares more than it may inflate to", async () => {
    const { arrayBuffer } = workbookFile("portes.xlsx", { Portes: [["Repère", "Vantaux"], ["P01", 2]] });
    const bytes = new Uint8Array(await arrayBuffer());
    const view = new DataView(bytes.buffer);
    const end = bytes.byteLength - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    view.setUint32(view.getUint32(end + 16, true) + 24, 0x7fffffff, true);
    expect(await readDoorTableFile(fileOf("portes.xlsx", bytes), "schedule"))
      .toEqual({ refusal: "Le classeur décompressé est trop volumineux. Enregistrez la feuille utile seule, en .xlsx ou en .csv." });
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
    const referenced = readHardwareSetRows(matrixOf("Ensemble;Article;Référence;Par vantail\nQ1;Paumelle;P-A;3"));
    const written = doorTableText({ kind: "hardware", reading: referenced });
    expect(written).toBe("Ensemble;Article;Référence;Par ouverture;Par vantail\nQ1;Paumelle;P-A;0;3");
    expect(readHardwareSetRows(matrixOf(written)).entries).toEqual(referenced.entries);
  });
});

describe("reconcileDoorSchedule", () => {
  it("counts one opening, two leaves and leaf-specific hinges per double door", () => {
    expect(reconcileDoorSchedule(plan("P02"), [door("P02", 2, "Q1")], [part("Q1", "Paumelle", 0, 3)])).toMatchObject({
      openings: 1, matched: 1, leaves: 2, parts: [{ part: "Paumelle", reference: "", quantity: 6 }], review: [],
      missingFromSchedule: [], missingFromPlan: [], inconsistencies: [],
    });
  });

  it("adds each article over every opening of the plan and the sets that share it, by reference when given", () => {
    const result = reconcileDoorSchedule(plan("P01", "P01", "p 02", "P10"),
      [door("P01", 2, "Q1"), door("P02", 1, "q2"), door("P10", 1, "Q2")],
      [part("Q1", "Paumelle", 0, 3, 1, "P-A"), part("Q1", "Serrure", 1, 0), part("Q2", "paumelle", 0, 3, 1, "P-B"),
        part("Q2", "serrure", 1, 0)]);
    expect(result).toMatchObject({ openings: 4, matched: 4, leaves: 6, review: [] });
    expect(result.parts).toEqual([
      { part: "Paumelle", reference: "P-A", quantity: 12 }, { part: "paumelle", reference: "P-B", quantity: 6 },
      { part: "Serrure", reference: "", quantity: 4 },
    ]);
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
    const result = reconcileDoorSchedule(plan("P01", "P02", "P03", "P03", "P04", "P05"),
      [door("P01", 1, "Q1"), door("P01", 2, "Q1"), door("P02", 1, "Q1"), door("P02", 1, "Q2"), door("P03", 1, "Q1", 3),
        door("P04", 1, "Q9"), door("P04", 1, ""), door("P05", 1, "Q1", 6, 8), door("P05", 1, "Q1", null, 9)],
      [part("Q1", "Paumelle", 0, 3), part("Q2", "Paumelle", 0, 4)]);
    expect(result.inconsistencies.map((line) => [line.mark, line.issues])).toEqual([
      ["P01", ["vantaux contradictoires (1 et 2)"]],
      ["P02", ["ensembles contradictoires (Q1, Q2)"]],
      ["P03", ["3 en nomenclature, 2 sur le plan"]],
      ["P04", ["ensemble « Q9 » absent des ensembles"]],
      ["P05", ["quantité non renseignée ligne 9", "au moins 6 en nomenclature, 1 sur le plan"]],
    ]);
    expect(result).toMatchObject({ openings: 6, matched: 4, leaves: 4, parts: [{ part: "Paumelle", quantity: 9 }] });
  });

  it("carries the lines left out of either table to the repères and sets they leave uncertain", () => {
    const result = reconcileDoorSchedule(plan("P01", "P07"), [door("P01", 1, "Q1")], [part("Q1", "Paumelle", 0, 3)], {
      schedule: [{ row: 14, key: "P07", where: "feuille « RDC »", message: "vantaux « 3 » : 1 ou 2 attendu" },
        { row: 15, where: "feuille « RDC »", message: "repère manquant" }],
      hardware: [{ row: 4, key: "q1", where: "ensembles.csv", message: "Serrure · quantité « 1,5 » : nombre entier attendu" }],
    });
    expect(result.inconsistencies.map((line) => [line.mark, line.issues])).toEqual([
      ["P01", ["ensemble « Q1 » incomplet : 1 ligne(s) écartée(s)"]],
      ["P07", ["feuille « RDC », ligne 14 écartée (vantaux « 3 » : 1 ou 2 attendu)"]],
    ]);
    expect(result).toMatchObject({ matched: 1, missingFromSchedule: [], parts: [{ part: "Paumelle", quantity: 3 }] });
    expect(result.review).toContain("Ensembles · ensembles.csv, ligne 4 écartée (Serrure · quantité « 1,5 » : nombre entier attendu)");
    expect(result.review).toContain("Nomenclature · feuille « RDC », ligne 15 écartée (repère manquant)");
  });

  it("reconciles the repères alone when no hardware set is given", () => {
    const result = reconcileDoorSchedule(plan("P01"), [door("P01", 2, "")], []);
    expect(result).toMatchObject({ matched: 1, leaves: 2, parts: [], review: [] });
  });

  it("asks for a set when the hardware sets are given but the schedule names none for a repère", () => {
    expect(reconcileDoorSchedule(plan("P01"), [door("P01", 2, "")], [part("Q1", "Paumelle", 0, 3)]).review)
      .toEqual(["P01 · ensemble de quincaillerie non renseigné"]);
  });

  it("counts a set's line read twice once, and says when two lines of a set disagree", () => {
    const result = reconcileDoorSchedule(plan("P01", "P02"), [door("P01", 1, "Q1"), door("P02", 1, "Q2")], [
      part("Q1", "Paumelle", 0, 3, 2), part("Q1", "Serrure", 1, 0, 3), part("Q1", "paumelle", 0, 3, 9),
      part("Q2", "Butée", 1, 0, 4, "BT-1"), part("Q2", "Butée murale", 2, 0, 5, "BT-1"),
    ]);
    expect(result.parts).toEqual([
      { part: "Butée", reference: "BT-1", quantity: 1 }, { part: "Paumelle", reference: "", quantity: 3 },
      { part: "Serrure", reference: "", quantity: 1 },
    ]);
    expect(result.review).toEqual(["P02 · ensemble « Q2 » : quantités divergentes pour Butée (réf. BT-1)"]);
  });

  it("keeps the inner spaces of a reference, and says when every line of a set was left out", () => {
    const result = reconcileDoorSchedule(plan("P01", "P02"), [door("P01", 1, "Q1"), door("P02", 1, "Q2")],
      [part("Q1", "Paumelle", 0, 3, 2, "PA 01"), part("Q1", "Paumelle", 0, 1, 3, "PA01")],
      { hardware: [{ row: 4, key: "Q2", message: "Serrure · quantité « 1,5 » : nombre entier attendu" }] });
    expect(result.parts.map((found) => [found.reference, found.quantity])).toEqual([["PA 01", 3], ["PA01", 1]]);
    expect(result.inconsistencies.map((line) => [line.mark, line.issues]))
      .toEqual([["P02", ["ensemble « Q2 » non compté : ses 1 ligne(s) ont été écartées"]]]);
    expect(reconcileDoorSchedule(plan("P02"), [door("P02", 1, "Q2")], [],
      { hardware: [{ row: 4, key: "Q2", message: "Serrure · quantité « 1,5 » : nombre entier attendu" }] }).review)
      .toContain("P02 · ensemble « Q2 » non compté : ses 1 ligne(s) ont été écartées");
  });
});

describe("doorReconciliationCsv", () => {
  it("exports the summary and the lines left out for Excel, and keeps every text cell inert", () => {
    const result = reconcileDoorSchedule(plan("=HYPERLINK(\"x\")", "P01"),
      [door("P01", 1, "+Q1"), door("@P05", 1, "+Q1")], [part("+Q1", "-Paumelle; inox", 0, 3, 1, "@R1")],
      { hardware: [{ row: 3, where: "=evil.csv", message: "-ensemble manquant" }] });
    const csv = doorReconciliationCsv(result, "=Plan RDC.pdf");
    expect(csv.startsWith("﻿Source;'=Plan RDC.pdf\r\n")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toContain("Lignes écartées;1");
    expect(lines).toContain("Article;Référence;Quantité");
    expect(lines).toContain("\"'-Paumelle; inox\";'@R1;3");
    expect(lines).toContain("Repère;Ouvertures sur le plan;Quantité en nomenclature;Vantaux;Ensemble;Écart");
    expect(lines).toContain("\"'=HYPERLINK(\"\"x\"\")\";1;;;;absent de la nomenclature");
    expect(lines).toContain("'@P05;0;;1;'+Q1;non repéré sur le plan");
    expect(lines).toContain("P01;1;;1;'+Q1;");
    expect(lines).toContain("Ensembles;'=evil.csv;3;;'-ensemble manquant");
    expect(lines.filter((line) => /(^|;)"?[=+\-@]/.test(line))).toEqual([]);
  });
});
