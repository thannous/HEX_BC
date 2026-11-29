import * as XLSX from "xlsx";

import { inspectCostingWorkbookColumns } from "./costing-workbook";
import { excludeWorkbookRows, mergeWorkbookEdits, workbookExcludedRows, type WorkbookEdit } from "./costing-workbook-edits";
import {
  applyWorkbookFileEdits,
  readCostingWorkbookFile,
  workbookFileCostingShape,
  workbookFileHiddenRows,
  workbookFileOriginalRows,
  workbookFileRecognisedColumns,
  type CostingWorkbookRows,
} from "./costing-workbook-file";

/**
 * Fictional sheets and random sequences of corrections for the lot 7 tests: the import screen's chain of a change
 * (corrections, header renames, rows set aside and taken back), with the public functions only. Every value is
 * invented. The cells Excel shows otherwise than they hold (zero-padded codes, sizes with their unit, links) and a
 * header repeated at a page break make the file's own display part of every reading.
 */

type Cell = string | number | null;

export const COSTING_HEADERS = [
  "Fiabilité (/10)", "ID", "Matériau", "Dimension", "Caractéristique", "Précision", "norme", "Unité", "PR. FO", "Type FO",
  "Commentaire", "F1_nom", "F1_ref", "F1_URL", "F2_nom", "F2_ref", "Type_ligne",
];
export const LIST_HEADERS = ["Référence", "Désignation", "Unité", "Prix HT", "Famille", "Matériau", "Fournisseur", "Réf. fournisseur"];

/** A deterministic generator (mulberry32), so that a failing sequence is replayed from its seed. */
export function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (max: number) => Math.floor(next() * max), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] };
}

function book(rows: Cell[][], name: string, dress: (sheet: XLSX.WorkSheet) => void): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  dress(sheet);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, name);
  return XLSX.write(workbook, { bookType: "xlsx", type: "array", sheetStubs: true }) as ArrayBuffer;
}

const format = (sheet: XLSX.WorkSheet, r: number, c: number, z: string) => {
  const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
  if (cell) cell.z = z;
};

/** The costing workbook's sheet: sections, articles, a repeated reference, a note, codes and sizes Excel formats. */
export function costingWorkbook(articles = 24): ArrayBuffer {
  const at = (values: Record<string, Cell>) => COSTING_HEADERS.map((header) => (header in values ? values[header] : null));
  const rows: Cell[][] = [["Bible de chiffrage fictive"], COSTING_HEADERS];
  for (let index = 0; index < articles; index += 1) {
    if (index % 8 === 0) rows.push(at({ "Type_ligne": "Rub", "Caractéristique": `Rubrique fictive ${index / 8 + 1}` }));
    rows.push(at({
      "Type_ligne": index === 5 ? "Note" : "Art",
      "ID": index % 3 === 0 ? 100 + index : `Fic.${index % 4 === 1 ? "I4L" : "ROB"}.${index}`,
      "Matériau": index % 2 ? "Inox 304L soudé" : "Robinetterie", "Dimension": index % 3 === 1 ? 15 + index : `DN${15 + index}`,
      "Caractéristique": index % 5 === 0 ? `Vanne à boisseau fictive DN${15 + index}` : `Tube fictif ${index}`,
      "Précision": index % 4 === 0 ? "-" : `${index},3x2`, "Unité": index % 6 === 0 ? null : "U", "PR. FO": index % 7 === 0 ? "12,345" : 3 + index * 1.37,
      "Type FO": index % 4 === 1 ? "I4L" : "ROB", "Fiabilité (/10)": index % 9 === 0 ? 12 : index % 10,
      "F1_nom": `Fournisseur fictif ${index % 3}`, "F1_ref": index % 2 ? 4000 + index : `FF-${index}`,
      "F1_URL": index % 3 === 2 ? `https://fournisseur.example.test/p/${index}` : null,
      "F2_nom": index % 4 === 0 ? "Fournisseur fictif 9" : null, "F2_ref": index % 4 === 0 ? "voir devis" : null,
    }));
  }
  // A reference read twice.
  rows.push(at({ "Type_ligne": "Art", "ID": "fic.rob.2", "Caractéristique": "Tube fictif doublon", "Unité": "ml", "PR. FO": 4 }));
  return book(rows, "All_data", (sheet) => {
    rows.forEach((_, r) => {
      if (r < 2) return;
      format(sheet, r, COSTING_HEADERS.indexOf("ID"), "00000");
      format(sheet, r, COSTING_HEADERS.indexOf("F1_ref"), "000000");
      format(sheet, r, COSTING_HEADERS.indexOf("Dimension"), "0\" mm\"");
      const link = sheet[XLSX.utils.encode_cell({ r, c: COSTING_HEADERS.indexOf("F1_URL") })] as XLSX.CellObject | undefined;
      if (link?.v) link.l = { Target: String(link.v) };
    });
    sheet["!rows"] = rows.map((_, r) => (r === 6 ? { hidden: true } : {}));
  });
}

/** A list of articles: its usual headers read at load, a header row repeated at a page break, zero-padded codes. */
export function articleList(articles = 24): ArrayBuffer {
  const rows: Cell[][] = [LIST_HEADERS];
  for (let index = 0; index < articles; index += 1) {
    if (index === 12) rows.push([...LIST_HEADERS.slice(0, 3), "Prix HT 2027"]);
    rows.push([
      index % 2 ? 500 + index : `LST-${index}`, index % 5 === 4 ? null : `Coude fictif DN${15 + index}${index % 3 ? " — acier" : ""}`,
      index % 4 ? "u" : null, index % 6 === 0 ? "#N/A" : 2 + index * 1.21, `Famille fictive ${index % 3}`, index % 2 ? "Acier noir" : "Cuivre",
      index % 3 ? `Fournisseur fictif ${index % 2}` : null, index % 3 ? `RF-${index}` : null,
    ]);
  }
  rows.push(["lst-3", "Coude fictif doublon", "u", 9]);
  return book(rows, "Tarif", (sheet) => {
    rows.forEach((_, r) => { if (r > 0) format(sheet, r, 0, "00000"); });
    sheet["!rows"] = rows.map((_, r) => (r === 4 ? { hidden: true } : {}));
  });
}

/** What the screen holds: the file's rows, the office's corrections, the rows it set aside and the hidden ones kept out. */
export type ScreenState = {
  base: CostingWorkbookRows;
  costingShape: boolean;
  edits: WorkbookEdit[];
  own: ReadonlySet<number>;
  hidden: ReadonlySet<number>;
};

/** The screen's state once a file is read: the usual headers of a list taken for their columns, hidden rows out. */
export async function openWorkbook(bytes: ArrayBuffer): Promise<ScreenState> {
  const base = await readCostingWorkbookFile(bytes);
  const costingShape = workbookFileCostingShape(base);
  const edits = costingShape ? [] : workbookFileRecognisedColumns(applyWorkbookFileEdits(base, [])).edits;
  return { base, costingShape, edits, own: new Set(), hidden: new Set(workbookFileHiddenRows(base)) };
}

/** The rows the screen reads and sends for a state, as `CostingWorkbookImport` computes them. */
export function screenRows({ base, costingShape, edits, own, hidden }: ScreenState) {
  const mapped = applyWorkbookFileEdits(base, edits);
  const inspection = inspectCostingWorkbookColumns(mapped, { costingShape });
  const left = workbookExcludedRows(own, hidden, inspection.headerRow);
  return { mapped, inspection, rows: excludeWorkbookRows(mapped, left.rows, inspection.headerRow) };
}

const VALUES: readonly (string | null)[] = [
  null, "", "Tube fictif corrigé", "Vanne fictive DN40", "Fic.ROB.2", "fic.rob.2", "DB_All_data__Fic.ROB.2", "LST-3", "lst-3", "00103",
  "#N/A", "#REF!", "Rub", "Art", "rub", "Note", "12,5", "abc", " 40 mm ", "DN50", "-", "Référence", "Désignation", "u", "ml",
  "https://fournisseur.example.test/p/autre", "idem", "Devis n° 70102", "Fournisseur fictif 1", "7", "x".repeat(300),
];
const HEADER_NAMES: readonly (string | null)[] = [
  null, "ID", "Référence", "Réf", "Caractéristique", "Désignation", "Libellé", "PR. FO", "Prix", "Prix HT", "Type_ligne", "Type",
  "Unité", "Matériau", "Dimension", "F1_nom", "F1_ref", "Fournisseur", "Type FO", "Famille", "Note libre", "Référence (non lue)",
];

/**
 * One random change of the screen's state, as the office makes them: a cell corrected (the journal keeps the latest
 * value per cell), a header renamed or emptied, a correction undone, a row set aside or taken back, every row back.
 */
export function randomChange(state: ScreenState, draw: ReturnType<typeof random>): ScreenState {
  const { mapped, inspection } = screenRows(state);
  const headerRow = inspection.headerRow ?? 1;
  const width = Math.max(...mapped.map((cells) => cells.length)) + 1;
  const merge = (added: WorkbookEdit[]) =>
    mergeWorkbookEdits(workbookFileOriginalRows(state.base, [...state.edits, ...added], inspection.headerRow), state.edits, added);
  const choice = draw.next();
  if (choice < 0.55) {
    const row = headerRow + 1 + draw.int(mapped.length - headerRow + 1);
    const column = draw.next() < 0.8 && inspection.found.length ? draw.pick(inspection.found).index : draw.int(width);
    return { ...state, edits: merge([{ row, column, value: draw.pick(VALUES) }]) };
  }
  if (choice < 0.68) return { ...state, edits: merge([{ row: headerRow, column: draw.int(width), value: draw.pick(HEADER_NAMES) }]) };
  if (choice < 0.76 && state.edits.length) {
    const undone = draw.int(state.edits.length);
    return { ...state, edits: state.edits.filter((_, index) => index !== undone) };
  }
  if (choice < 0.92) {
    const row = headerRow + 1 + draw.int(Math.max(1, mapped.length - headerRow));
    const own = new Set(state.own);
    if (own.has(row)) own.delete(row);
    else own.add(row);
    const hidden = new Set(state.hidden);
    hidden.delete(row);
    return { ...state, own, hidden };
  }
  return { ...state, own: new Set(), hidden: new Set() };
}
