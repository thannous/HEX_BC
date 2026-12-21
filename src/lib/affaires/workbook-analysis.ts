import { dedicatedLot, identify, numberPattern } from "./dce-triage";
import type { SampleSheet } from "./dce-workbook";

export type TableSource = {
  sheet: number;
  name: string;
  header: number;
  first: number;
  last: number;
  label: string;
  quantity?: string;
  candidates?: string[];
  unit?: string;
  code?: string;
  material: boolean;
  ambiguous: boolean;
};

export type WorkbookStudy = {
  kind: "excel";
  total: number;
  read: number;
  hidden: number;
  empty: number;
  limited: number;
  uncached: number;
  lots: { number: string; sheet: number; source: string; found: string[]; tabs?: { sheet: number; name: string }[] }[];
  excessLots: boolean;
  tables: TableSource[];
  omitted: number;
};

const normalized = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const description =
  /^(?:designation|description|libelle|ouvrage|prestation|equipements?|equipment|materiel|material|articles?|item description|product name|(?:\w+ ){1,2}equipment)(?: des? (?:ouvrages|travaux|prestations|articles|materiels))?$/;
const quantities =
  /^(?:quantit(?:e|es|y|ies)|qtes?|qt|qty|nombre|nb|no of units)(?: (?:totale?s?|total|prevue?s?|marche|dce|entreprise|u|ml|m|m2|m3|kg))?$/;
const unit = /^(?:unites?|units?|u|uom|un|ud)$/;
const code =
  /^(?:repere|code|reference|ref|tag|item no|article no|part number|modele?|model|marque|brand|product references?)$/;
const equipment =
  /\b(?:equipment|equipements?|materiels?|material|nomenclature|fournitures?|bill of materials|bom|products?|articles?)\b/;
const numeric = /^(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?(?:\s*(?:u|m[l²³23]?|kg|pcs?))?$/i;

type Row = SampleSheet["rows"][number];

function header(row: Row) {
  const fields = Object.entries(row.cells).map(([col, text]) => ({ col, title: normalized(text) }));
  const label = fields.find((f) => description.test(f.title));
  if (!label) return;
  const quantity = fields.filter((f) => quantities.test(f.title)).map((f) => f.col);
  const ref = fields.find((f) => code.test(f.title))?.col;
  if (!ref && !quantity.length) return;
  return {
    label: label.col,
    quantity,
    code: ref,
    unit: fields.find((f) => unit.test(f.title))?.col,
    equipment: equipment.test(label.title),
  };
}

function findTables(sheet: SampleSheet, index: number, found: (source: TableSource) => void) {
  const { rows, name } = sheet;
  for (let i = 0; i < rows.length; i++) {
    const head = header(rows[i]);
    if (!head) continue;
    const { label, code, quantity, unit } = head;
    const material = head.equipment || (!quantity.length && !!code) || equipment.test(normalized(name));
    let first = 0,
      last = 0;
    for (let j = i + 1; j < rows.length; j++) {
      const row = rows[j];
      if (row.number - (last || rows[i].number) > 10 || header(row)) break;
      const title = row.cells[label];
      if (!title) continue;
      if (/^(?:sous total|total|subtotal|grand total|recapitulatif)\b/.test(normalized(title))) break;
      if (!/\p{L}/u.test(title)) continue;
      if (
        quantity.length
          ? !quantity.some((col) => numeric.test(row.cells[col] ?? ""))
          : !code || !row.cells[code]
      )
        continue;
      first ||= row.number;
      last = row.number;
    }
    if (!first) continue;
    found({
      sheet: index,
      name: name.slice(0, 80),
      header: rows[i].number,
      first,
      last,
      label,
      quantity: quantity.length === 1 ? quantity[0] : undefined,
      candidates: quantity.length > 1 ? quantity.slice(0, 8) : undefined,
      code,
      unit,
      material,
      ambiguous: quantity.length > 1,
    });
  }
}

// Only locations and coverage are persisted in the deposit. Never total a schedule or
// turn a workbook into a measuring source. Repeated headers can describe the same item.
export function studyWorkbook(sheets: SampleSheet[]): WorkbookStudy {
  const study: WorkbookStudy = {
    kind: "excel",
    total: sheets.length,
    hidden: 0,
    read: 0,
    empty: 0,
    limited: 0,
    uncached: 0,
    tables: [],
    omitted: 0,
    lots: [],
    excessLots: false,
  };
  const evidence = new Map<string, WorkbookStudy["lots"][number]>();
  const numbers = new RegExp(numberPattern.source, "ig");
  sheets.forEach((s, index) => {
    if (s.state === "hidden") {
      study.hidden++;
      return;
    }
    if (s.state !== "read") return;
    study.read++;
    if (s.truncated) study.limited++;
    if (s.uncached) study.uncached++;
    if (!s.rows.length) study.empty++;
    function inspectLot(text: string, address?: string) {
      if (!/lot/i.test(text)) return;
      const mentions = Array.from(text.replaceAll("_", " ").matchAll(numbers));
      for (const match of mentions) {
        const number = match[1].toUpperCase();
        const previous = evidence.get(number);
        if (previous?.found.length) continue;
        if (!previous && evidence.size >= 20) {
          study.excessLots = true;
          continue;
        }
        // A tab can give only the number. Cite the first single-lot mention
        // that actually identifies the trade, keeping the original lot order.
        const found = mentions.length === 1 ? identify(text).found : [];
        if (previous && !found.length) continue;
        const source = s.name.slice(0, 80) + (address ? " · " + address : "");
        evidence.set(number, { number, sheet: index, source, found });
      }
    }
    inspectLot(s.name);
    for (const row of s.rows)
      for (const [col, text] of Object.entries(row.cells)) inspectLot(text, col + row.number);
    findTables(s, index, (table) => {
      if (study.tables.length < 24) study.tables.push(table);
      else study.omitted++;
    });
  });
  study.lots = [...evidence.values()];
  // The trade may be identified in a summary before the actual lot sheet.
  // Keep the citation and the location of the working tab independently.
  if (evidence.size > 1) sheets.forEach(({ name, state, rows }, sheet) => {
    if (state !== "read" || !rows.length) return;
    const lot = evidence.get(dedicatedLot(name) ?? "");
    if (lot) (lot.tabs ??= []).push({ sheet, name: name.slice(0, 80) });
  });
  return study;
}

export function tableKind(t: TableSource) {
  if (t.ambiguous) return "Plusieurs colonnes de quantités";
  if (t.material && t.quantity) return "Liste de matériel avec quantités";
  return t.material ? "Liste de matériel" : "Tableau de quantités";
}

export function tablePosition(t: TableSource) {
  const columns = [t.label, t.code, t.quantity, ...(t.candidates ?? []), t.unit]
    .filter(Boolean)
    .map((col) => col + String(t.header));
  return (
    t.name +
    " · " +
    columns.join(", ") +
    " · " +
    (t.first === t.last ? "ligne " + t.first : "lignes " + t.first + " à " + t.last)
  );
}

export function workbookCoverage(s: WorkbookStudy) {
  const missing = s.total - s.read - s.hidden;
  return [
    s.read + " / " + s.total + (s.total === 1 ? " feuille lue" : " feuilles lues"),
    s.hidden && s.hidden + " masquée(s) ignorée(s)",
    missing && missing + " inaccessible(s)",
    s.empty && s.empty + " sans valeur lisible",
    s.limited && s.limited + " lecture(s) partielle(s)",
    s.excessLots && "20 premiers lots affichés",
    s.uncached && "Formules sans résultat fiable ignorées",
    s.omitted && s.omitted + " autre(s) tableau(x) non affiché(s)",
  ]
    .filter(Boolean)
    .join(" · ");
}

// Keep the original text budget. Reserve evidence and names before sharing the rest
// round-robin. The first large or decorative sheet cannot starve the later ones.
export function workbookSnippet(fileName: string, sheets: SampleSheet[], study: WorkbookStudy) {
  const lines = ["Workbook: " + fileName, workbookCoverage(study)];
  const visible = sheets.flatMap((s, i) => (s.state === "read" ? [{ s, i }] : []));
  for (const t of study.tables) lines.push(tableKind(t) + " · " + tablePosition(t));
  for (const { s, i } of visible) lines.push("Sheet " + (i + 1) + ": " + s.name.slice(0, 32));
  let length = lines.join("\n").length;
  function add(row: Row, i: number) {
    if (length >= 12000) return;
    const line = "[" + (i + 1) + "!" + row.number + "] " + Object.values(row.cells).join(" | ").slice(0, 300);
    lines.push(line);
    length += line.length + 1;
  }
  const picked = new Set<Row>();
  for (const t of study.tables) {
    for (const row of sheets[t.sheet].rows) {
      if (row.number !== t.header && row.number !== t.first) continue;
      add(row, t.sheet);
      picked.add(row);
    }
  }
  for (let r = 0; r < 12 && length < 12000; r++) {
    for (const { s, i } of visible) if (s.rows[r] && !picked.has(s.rows[r])) add(s.rows[r], i);
  }
  return lines.join("\n").slice(0, 12000).toWellFormed();
}
