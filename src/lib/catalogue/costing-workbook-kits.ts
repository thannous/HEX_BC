import { costingWorkbookHeaderName } from "@/lib/catalogue/costing-workbook";
import { workbookPriceCents } from "@/lib/catalogue/costing-workbook-purchases";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

/**
 * The kits of the costing workbook (« Kits », one row per kit, and « Kits_Lignes », one row per component), read as
 * reusable ouvrages of the estimate library (estimate_assemblies and their lines). Shared by the browser, which sends
 * only these columns, and the server, which reads them again.
 *
 * A kit line keeps what the workbook prices it with: its quantity per unit of the kit (« Qte »), its supply cost
 * (« PR. FO », integer cents, a finer price rounded half up), its coefficients (« K FO », « K MO »), its supply and
 * labour types (« Type FO », « Type MO ») and its hours per unit (« h MO »). An ouvrage line stores its hours for its
 * quantity (h_mo, three decimals, as default_quantity) and an engine 3 estimate divides them back by the quantity,
 * exact to four decimals: a line whose hours for its quantity do not fit three decimals is flagged (`hours_inexact`),
 * its hours rounded.
 */

export const WORKBOOK_KITS_SHEET = "Kits";
export const WORKBOOK_KIT_LINES_SHEET = "Kits_Lignes";
/** What replace_estimate_assembly_contents and the ouvrage schema accept. */
export const WORKBOOK_KIT_MAX_LINES = 50;
export const WORKBOOK_KIT_NAME_MAX = 160;

type Cell = string | number | boolean | null;
export type WorkbookKitSheet = typeof WORKBOOK_KITS_SHEET | typeof WORKBOOK_KIT_LINES_SHEET;

const KIT_COLUMNS = {
  id: "ID_kit",
  designation: "Désignation",
  unit: "U",
  family: "Famille",
  material: "Matériau",
  note: "Note kit",
  status: "Statut",
  state: "État chiffrage",
} as const;

const LINE_COLUMNS = {
  kit: "ID_kit",
  component: "ID_comp",
  designation: "Désignation",
  dimension: "Dimension",
  quantity: "Qte",
  unit: "U",
  price: "PR. FO",
  supplyType: "Type FO",
  kFo: "K FO",
  hours: "h MO",
  laborType: "Type MO",
  kMo: "K MO",
  comment: "Commentaire",
} as const;

export const WORKBOOK_KIT_HEADERS: Record<WorkbookKitSheet, readonly string[]> = {
  [WORKBOOK_KITS_SHEET]: Object.values(KIT_COLUMNS),
  [WORKBOOK_KIT_LINES_SHEET]: Object.values(LINE_COLUMNS),
};

/** The columns that hold codes: a number formatted « 000042 » is the code « 000042 », as on « All_data ». */
export const WORKBOOK_KIT_CODE_HEADERS: Record<WorkbookKitSheet, readonly string[]> = {
  [WORKBOOK_KITS_SHEET]: [KIT_COLUMNS.id],
  [WORKBOOK_KIT_LINES_SHEET]: [LINE_COLUMNS.kit, LINE_COLUMNS.component],
};

export type WorkbookKitLine = {
  row: number;
  /** « ID_comp »: the workbook code of the article the line is made of. */
  component_code: string | null;
  title: string;
  unit: string | null;
  /** Per unit of the kit, three decimals. */
  quantity: number;
  unit_cost_cents: number;
  rounded_from: number | null;
  supply_type_code: string | null;
  labor_type: string | null;
  k_fo: number;
  k_fo_manual: boolean;
  k_mo: number;
  /** « h MO »: hours per unit of the component, four decimals. */
  hours_per_unit: number;
  /** Hours for the line's quantity, as an ouvrage line stores them (three decimals). */
  h_mo: number;
  /** Total hours alone cannot reproduce the workbook rate (rounding or zero quantity). */
  hours_inexact: boolean;
  comment: string | null;
};

export type WorkbookKit = {
  row: number;
  code: string;
  name: string;
  unit: string | null;
  description: string | null;
  status: string | null;
  state: string | null;
  lines: WorkbookKitLine[];
};

export type WorkbookKitIssueReason =
  | "kit_without_lines"
  | "kit_with_unreadable_lines"
  | "too_many_lines"
  | "duplicate_kit"
  | "line_without_kit"
  | "quantity_unreadable"
  | "number_unreadable";

export type WorkbookKitIssue = {
  sheet: WorkbookKitSheet;
  row: number;
  kit_code: string | null;
  reason: WorkbookKitIssueReason;
  value: string | null;
};

export type WorkbookKitReading = {
  kits: WorkbookKit[];
  issues: WorkbookKitIssue[];
  missing_headers: Array<{ sheet: WorkbookKitSheet; headers: string[] }>;
};

const text = (value: Cell | undefined) => (value === null || value === undefined ? "" : String(value).trim());
const orNull = (value: string) => value || null;

function numberOf(value: Cell | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const written = text(value).replace(/\s/g, "").replace(",", ".");
  return /^-?\d+(?:\.\d+)?$/.test(written) ? Number(written) : null;
}

/** A unit as the referential codes it, else as written; a number or nothing is no unit. */
function unitOf(value: Cell | undefined): string | null {
  const written = text(value);
  if (!written || /^\d+(?:[.,]\d+)?$/.test(written)) return null;
  return (normalizeMeasurementUnit(written).unitCode ?? written).slice(0, 50);
}

function headerIndexOf(rows: readonly (readonly Cell[])[], required: readonly string[]): number | null {
  const names = required.map(costingWorkbookHeaderName);
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const header = new Set(rows[index].map(costingWorkbookHeaderName));
    if (names.every((name) => header.has(name))) return index;
  }
  return null;
}

function reader<T extends Record<string, string>>(header: readonly Cell[], columns: T) {
  const index = new Map(header.map((cell, position) => [costingWorkbookHeaderName(cell), position] as const).reverse());
  const positions = Object.fromEntries(Object.entries(columns).map(([key, name]) => [key, index.get(costingWorkbookHeaderName(name))]));
  return (cells: readonly Cell[], key: keyof T): Cell => {
    const position = positions[key as string];
    return position === undefined ? null : cells[position] ?? null;
  };
}

const KIT_REQUIRED = [KIT_COLUMNS.id, KIT_COLUMNS.designation];
const LINE_REQUIRED = [LINE_COLUMNS.kit, LINE_COLUMNS.component, LINE_COLUMNS.designation, LINE_COLUMNS.quantity];

export function readWorkbookKits(input: {
  kits?: readonly (readonly Cell[])[] | null;
  kitLines?: readonly (readonly Cell[])[] | null;
}): WorkbookKitReading {
  const reading: WorkbookKitReading = { kits: [], issues: [], missing_headers: [] };
  const kitRows = input.kits ?? [];
  const lineRows = input.kitLines ?? [];
  const kitHeader = headerIndexOf(kitRows, KIT_REQUIRED);
  const lineHeader = headerIndexOf(lineRows, LINE_REQUIRED);
  if (kitHeader === null) reading.missing_headers.push({ sheet: WORKBOOK_KITS_SHEET, headers: KIT_REQUIRED });
  if (lineHeader === null) reading.missing_headers.push({ sheet: WORKBOOK_KIT_LINES_SHEET, headers: LINE_REQUIRED });
  if (kitHeader === null || lineHeader === null) return reading;

  const issue = (sheet: WorkbookKitSheet, row: number, kit: string | null, reason: WorkbookKitIssueReason, value: string | null = null) =>
    reading.issues.push({ sheet, row, kit_code: kit, reason, value });

  const kitCell = reader(kitRows[kitHeader], KIT_COLUMNS);
  const byCode = new Map<string, WorkbookKit>();
  kitRows.forEach((cells, index) => {
    if (index <= kitHeader) return;
    const code = text(kitCell(cells, "id"));
    if (!code) return;
    const key = code.toLocaleLowerCase("fr-FR");
    if (byCode.has(key)) {
      issue(WORKBOOK_KITS_SHEET, index + 1, code, "duplicate_kit");
      return;
    }
    const designation = text(kitCell(cells, "designation")) || code;
    const description = [text(kitCell(cells, "family")), text(kitCell(cells, "material")), text(kitCell(cells, "note"))]
      .filter(Boolean).join(" · ");
    const kit: WorkbookKit = {
      row: index + 1, code, name: designation.slice(0, WORKBOOK_KIT_NAME_MAX), unit: unitOf(kitCell(cells, "unit")),
      description: orNull(description.slice(0, 2000)), status: orNull(text(kitCell(cells, "status"))),
      state: orNull(text(kitCell(cells, "state"))), lines: [],
    };
    byCode.set(key, kit);
    reading.kits.push(kit);
  });

  const lineCell = reader(lineRows[lineHeader], LINE_COLUMNS);
  // A kit with a line the reader refuses is not imported at all: cut of that line, it would be created incomplete and
  // underpriced, and a later import would count it as already there.
  const unreadable = new Set<WorkbookKit>();
  lineRows.forEach((cells, index) => {
    if (index <= lineHeader) return;
    const kitCode = text(lineCell(cells, "kit"));
    if (!kitCode) return;
    const row = index + 1;
    const kit = byCode.get(kitCode.toLocaleLowerCase("fr-FR"));
    if (!kit) return issue(WORKBOOK_KIT_LINES_SHEET, row, kitCode, "line_without_kit");
    const quantity = numberOf(lineCell(cells, "quantity"));
    if (quantity === null || quantity < 0) {
      unreadable.add(kit);
      return issue(WORKBOOK_KIT_LINES_SHEET, row, kitCode, "quantity_unreadable", orNull(text(lineCell(cells, "quantity"))));
    }
    const priceCell = lineCell(cells, "price");
    const price = text(priceCell) === "" ? { cents: 0, rounded_from: null } : workbookPriceCents(priceCell);
    const hours = text(lineCell(cells, "hours")) === "" ? 0 : numberOf(lineCell(cells, "hours"));
    const kFoCell = lineCell(cells, "kFo");
    const kFoManual = text(kFoCell) !== "";
    const kFo = kFoManual ? numberOf(kFoCell) : 1;
    const kMo = text(lineCell(cells, "kMo")) === "" ? 1 : numberOf(lineCell(cells, "kMo"));
    if (!price || hours === null || hours < 0 || kFo === null || kFo < 0 || kMo === null || kMo < 0) {
      unreadable.add(kit);
      return issue(WORKBOOK_KIT_LINES_SHEET, row, kitCode, "number_unreadable",
        [priceCell, lineCell(cells, "hours"), lineCell(cells, "kFo"), lineCell(cells, "kMo")].map((value) => text(value)).join(" / "));
    }
    // Decimal arithmetic on integers: the quantity at three decimals, the hours per unit at four.
    const thousandths = Math.round(quantity * 1000);
    const tenThousandths = Math.round(hours * 10000);
    const product = thousandths * tenThousandths;
    const designation = text(lineCell(cells, "designation"));
    const dimension = text(lineCell(cells, "dimension"));
    const component = orNull(text(lineCell(cells, "component")));
    const title = (dimension && !designation.includes(dimension) ? `${designation} ${dimension}` : designation) || component || "Composant";
    kit.lines.push({
      row, component_code: component, title: title.slice(0, 500), unit: unitOf(lineCell(cells, "unit")),
      quantity: thousandths / 1000, unit_cost_cents: price.cents, rounded_from: price.rounded_from,
      supply_type_code: orNull(text(lineCell(cells, "supplyType"))), labor_type: orNull(text(lineCell(cells, "laborType"))),
      k_fo: Math.round(kFo * 1e6) / 1e6, k_fo_manual: kFoManual,
      k_mo: Math.round(kMo * 1000) / 1000, hours_per_unit: tenThousandths / 10000,
      h_mo: Math.round(product / 10000) / 1000,
      hours_inexact: product % 10000 !== 0 || (thousandths === 0 && tenThousandths > 0),
      comment: orNull(text(lineCell(cells, "comment")).slice(0, 500)),
    });
  });

  reading.kits = reading.kits.filter((kit) => {
    if (unreadable.has(kit)) issue(WORKBOOK_KITS_SHEET, kit.row, kit.code, "kit_with_unreadable_lines");
    else if (kit.lines.length === 0) issue(WORKBOOK_KITS_SHEET, kit.row, kit.code, "kit_without_lines", kit.status);
    else if (kit.lines.length > WORKBOOK_KIT_MAX_LINES) issue(WORKBOOK_KITS_SHEET, kit.row, kit.code, "too_many_lines", String(kit.lines.length));
    else return true;
    return false;
  });
  return reading;
}

/**
 * The company's labour role a workbook labour type stands for: the role named by the code itself (« MON »), or whose
 * name the code abbreviates from its first letter on (« MON » for « Monteur », « PLB » for « Plombier »). Null when
 * none or several do: the office chooses.
 */
export function matchWorkbookLaborRole<T extends { id: string; name: string }>(code: string, roles: readonly T[]): T | null {
  const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr-FR").replace(/[^a-z0-9]/g, "");
  const wanted = fold(code);
  if (!wanted) return null;
  const exact = roles.filter((role) => fold(role.name) === wanted);
  if (exact.length === 1) return exact[0];
  const abbreviates = (name: string) => {
    if (name[0] !== wanted[0]) return false;
    let position = 0;
    for (const letter of name) {
      if (letter === wanted[position]) position += 1;
      if (position === wanted.length) return true;
    }
    return false;
  };
  const matches = roles.filter((role) => abbreviates(fold(role.name)));
  return matches.length === 1 ? matches[0] : null;
}
