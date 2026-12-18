import { usesStandardLabor } from "./standard-labor";
import { effectiveKfoValue } from "@/lib/estimates/unified-kfo";
import { readEstimateEditorUnit } from "@/lib/estimates/editor-items";
import { parseKfoDraft } from "@/lib/estimates/editor-values";
import {
  SPREADSHEET_COLUMN_KEYS,
  parseCoefficientDraft,
  parseLineHoursDraft,
  parseQuantityInput,
  type EstimateItem,
} from "@/components/estimates/components/estimate-editor-row/shared";
import type { EstimateEditorItemPatch } from "@/hooks/useEstimateEditorItemsController";
import type { GridSelection } from "@/hooks/useGridNavigation";
import type { SpreadsheetNavigationRow } from "@/hooks/useSpreadsheetNavigation";
import { resolveUniqueEstimateType, type EstimateTypeOption } from "@/lib/estimates/type-search";
import { uiString } from "@/components/i18n/ui-copy";
import { PU_COLUMN_WRITE_REFUSAL_LABEL } from "@/lib/estimates/imposed-pu-copy";
import { resolveEstimateV3UnitInput } from "@/lib/estimates/v3-editor";
import type { FormulaStore } from "../context/EstimateFormulas";
import { formulaFields, type FormulaField, parseMeasureFormula, parsePurchasePriceCents, PURCHASE_PRICE_ERROR } from "@/lib/estimates/purchase-price-input";
import { centsEditorValue, type SupportedEstimateCurrency } from "@/lib/money";
import { formatDecimalInput, parseHoursPerUnit } from "@/lib/numeric-input/parsers";

// Cell-level clipboard, fill down and clear for the estimate grid. Everything
// here is pure: the grid hands a selection, this module answers with the text
// to copy or the inputs to write. A derived value (P.U., total) is never
// written; it can only be copied.

type ItemPatch = EstimateEditorItemPatch;
type PatchField = Extract<keyof ItemPatch & keyof EstimateItem, string>;

export type EstimateGridCellContext = {
  /** Engine 3 grid: units come from the referential, hours are per unit. */
  isV3: boolean;
  hideWorkshop?: boolean;
  formulas?: Pick<FormulaStore, "lookup">;
  currency: SupportedEstimateCurrency;
  supplyTypeOptions: readonly EstimateTypeOption[];
  laborRoleOptions: readonly EstimateTypeOption[];
  /** v1 only: sparse drafts keyed by server or temporary id. */
  legacyUnitByItemId: Readonly<Record<string, string>>;
};

export type EstimateGridCellWrite = {
  itemId: string;
  rowId: string;
  columnKey: string;
  patch: ItemPatch;
  /** v1 unit cell: the draft shown by the cell follows the write. */
  legacyUnitDraft?: string;
};

export type EstimateGridWritePlan = {
  writes: EstimateGridCellWrite[];
  /** Kept out of the numeric patch, even when only the expression changed. */
  formulas?: Array<{ id: string; field: FormulaField; text: string }>;
  /** Cells left untouched because their text could not be read. */
  rejected: Array<{ rowId: string; columnKey: string; message: string }>;
  /** Cells left untouched because the column is computed. */
  readOnlyCount: number;
};

type ParseResult =
  | { ok: true; patch: ItemPatch; legacyUnitDraft?: string }
  | { ok: false; message: string };

type ColumnDescriptor = {
  read: (item: EstimateItem, context: EstimateGridCellContext) => string;
  /** Absent on a computed column. */
  parse?: (text: string, item: EstimateItem, context: EstimateGridCellContext) => ParseResult;
  /** Stored inputs behind the cell, copied as they are by fill down. */
  fields?: (context: EstimateGridCellContext) => PatchField[];
  /** Why the stored value of this source must not be copied by fill down; null when it can. */
  fillRefusal?: (source: EstimateItem, context: EstimateGridCellContext) => string | null;
  /** « Suppr » on a computed column that stores an input behind it; null when there is nothing to clear. */
  clear?: (item: EstimateItem, context: EstimateGridCellContext) => ParseResult | null;
  /** Why a paste or a fill down never writes this computed column, said instead of a plain read-only count. */
  writeRefusal?: (context: EstimateGridCellContext) => string | null;
};

const K = SPREADSHEET_COLUMN_KEYS;

function ok(patch: ItemPatch, legacyUnitDraft?: string): ParseResult {
  return legacyUnitDraft === undefined ? { ok: true, patch } : { ok: true, patch, legacyUnitDraft };
}

function patchOf(field: PatchField, value: string | number | null): ItemPatch {
  return { [field]: value } as ItemPatch;
}

function refuse(message: string): ParseResult {
  return { ok: false, message };
}

function singleLine(text: string) {
  return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

/** The name the editor gives a designation typed empty: a row is never nameless. */
function emptyTitleOf(item: EstimateItem) {
  return item.item_type === "section" ? "Sans titre" : "Nouvelle ligne";
}

function numberColumn(options: {
  field: PatchField;
  read: (item: EstimateItem) => number | null | undefined;
  parse: (text: string) => number | null;
  emptyValue: number;
  label: string;
}): ColumnDescriptor {
  return {
    read: (item) => formatDecimalInput(options.read(item) ?? options.emptyValue),
    parse: (text) => {
      if (text.trim() === "") return ok(patchOf(options.field, options.emptyValue));
      const value = options.parse(text);
      return value === null
        ? refuse(`${options.label} : « ${text.trim()} » n'est pas un nombre accepté.`)
        : ok(patchOf(options.field, value));
    },
    fields: () => [options.field],
  };
}

function hoursColumn(options: {
  legacyField: PatchField;
  perUnitField: PatchField;
  label: string;
}): ColumnDescriptor {
  const fieldOf = (context: EstimateGridCellContext) =>
    context.isV3 ? options.perUnitField : options.legacyField;
  return {
    read: (item, context) => formatDecimalInput(Number(item[fieldOf(context)] ?? 0)),
    parse: (text, _item, context) => {
      if (text.trim() === "") return ok(patchOf(fieldOf(context), 0));
      const value = text.trimStart().startsWith("=")
        ? parseMeasureFormula(text, context.isV3)
        : context.isV3 ? parseHoursPerUnit(text) : parseLineHoursDraft(text);
      return value === null
        ? refuse(`${options.label} : « ${text.trim()} » n'est pas un nombre accepté.`)
        : ok(patchOf(fieldOf(context), value));
    },
    fields: (context) => [fieldOf(context)],
  };
}

function typeColumn(options: {
  field: PatchField;
  options: (context: EstimateGridCellContext) => readonly EstimateTypeOption[];
  label: string;
}): ColumnDescriptor {
  return {
    read: (item, context) => {
      const id = item[options.field];
      if (typeof id !== "string" || !id) return "";
      return options.options(context).find((option) => option.id === id)?.label ?? "";
    },
    parse: (text, _item, context) => {
      if (text.trim() === "") return ok(patchOf(options.field, null));
      const match = resolveUniqueEstimateType(options.options(context), text);
      return match
        ? ok(patchOf(options.field, match.id))
        : refuse(`${options.label} : « ${text.trim()} » ne désigne pas un type unique.`);
    },
    fields: () => [options.field],
    // A type that is no longer offered is refused when typed or pasted: fill
    // down does not spread it either.
    fillRefusal: (source, context) => {
      const id = source[options.field];
      if (typeof id !== "string" || !id) return null;
      const option = options.options(context).find((candidate) => candidate.id === id);
      return option?.disabled ? `${options.label} : « ${option.label} » n'est plus proposé.` : null;
    },
  };
}

const COEFFICIENT_LABEL = "Coefficient";

const COLUMN_DESCRIPTORS: Record<string, ColumnDescriptor> = {
  [K.title]: {
    read: (item) => item.title ?? "",
    parse: (text, item) => ok({ title: singleLine(text) || emptyTitleOf(item) }),
    fields: () => ["title"],
  },
  [K.quantity]: numberColumn({
    field: "quantity",
    read: (item) => item.quantity,
    parse: (text) => text.trimStart().startsWith("=") ? parseMeasureFormula(text, false) : parseQuantityInput(text),
    emptyValue: 0,
    label: "Quantité",
  }),
  [K.unit]: {
    read: (item, context) =>
      context.isV3 ? (item.unit_code ?? "") : readEstimateEditorUnit(item, context.legacyUnitByItemId),
    parse: (text, item, context) => {
      if (!context.isV3) {
        const value = singleLine(text);
        return ok({ description: value || null }, value);
      }
      const resolution = resolveEstimateV3UnitInput(singleLine(text), item.unit_code);
      if (resolution.kind === "invalid") return refuse(resolution.message);
      return ok(resolution.kind === "unit" ? { unit_code: resolution.unitCode } : {});
    },
    fields: (context) => [context.isV3 ? "unit_code" : "description"],
  },
  [K.unitPrice]: {
    read: (item, context) => centsEditorValue(item.unit_price_ht_cents ?? null, context.currency),
    parse: (text, _item, context) => {
      const cents = parsePurchasePriceCents(text, context.currency);
      return cents === null
        ? refuse(`Prix FO « ${text.trim()} ». ${PURCHASE_PRICE_ERROR}`)
        : ok({ unit_price_ht_cents: cents });
    },
    fields: () => ["unit_price_ht_cents"],
  },
  [K.supplyType]: typeColumn({
    field: "supply_type_id",
    options: (context) => context.supplyTypeOptions,
    label: "Famille FO",
  }),
  [K.kFo]: {
    read: (item, context) => formatDecimalInput(context.isV3 ? effectiveKfoValue(item.k_fo, item.fo_provision) : item.k_fo ?? 1),
    parse: (text, _item, context) => {
      const value = text.trim() === "" ? 1 : context.isV3 ? parseKfoDraft(text) : parseCoefficientDraft(text);
      return value === null ? refuse("K FO : coefficient invalide.") : ok(context.isV3 ? { k_fo: value, k_fo_manual: true } : { k_fo: value });
    },
    fields: () => ["k_fo"],
  },
  // The supplier cell opens the comparison panel: nothing to type, copy or paste.
  [K.supplier]: { read: () => "" },
  [K.hMo]: hoursColumn({ legacyField: "h_mo", perUnitField: "h_mo_per_unit", label: "Heures MO" }),
  [K.hMoAtelier]: hoursColumn({
    legacyField: "h_mo_atelier",
    perUnitField: "h_mo_atelier_per_unit",
    label: "Heures atelier",
  }),
  [K.hMoChantier]: hoursColumn({
    legacyField: "h_mo_chantier",
    perUnitField: "h_mo_chantier_per_unit",
    label: "Heures chantier",
  }),
  [K.laborRole]: typeColumn({
    field: "labor_role_id",
    options: (context) => context.laborRoleOptions,
    label: "Type MO",
  }),
  [K.laborRoleAtelier]: typeColumn({
    field: "labor_role_atelier_id",
    options: (context) => context.laborRoleOptions,
    label: "Type MO atelier",
  }),
  [K.laborRoleChantier]: typeColumn({
    field: "labor_role_chantier_id",
    options: (context) => context.laborRoleOptions,
    label: "Type MO chantier",
  }),
  [K.kMo]: numberColumn({
    field: "k_mo",
    read: (item) => item.k_mo,
    parse: parseCoefficientDraft,
    emptyValue: 1,
    label: `${COEFFICIENT_LABEL} K MO`,
  }),
  [K.kMoAtelier]: numberColumn({
    field: "k_mo_atelier",
    read: (item) => item.k_mo_atelier,
    parse: parseCoefficientDraft,
    emptyValue: 1,
    label: `${COEFFICIENT_LABEL} K MO atelier`,
  }),
  [K.kMoChantier]: numberColumn({
    field: "k_mo_chantier",
    read: (item) => item.k_mo_chantier,
    parse: parseCoefficientDraft,
    emptyValue: 1,
    label: `${COEFFICIENT_LABEL} K MO chantier`,
  }),
  [K.pu]: {
    read: (item, context) => centsEditorValue(item.pu_ht_cents ?? null, context.currency),
    // Engine 3: « Suppr » returns an imposed PU to the computed PU. A PU is imposed only by typing it in its cell: a
    // paste or a fill down would freeze computed prices without anyone choosing them (owner's decision, 08/12/2026).
    clear: (item, context) => (context.isV3 && item.imposed_pu_ht_cents != null ? ok({ imposed_pu_ht_cents: null }) : null),
    writeRefusal: (context) => (context.isV3 ? uiString(PU_COLUMN_WRITE_REFUSAL_LABEL) : null),
  },
  [K.total]: {
    read: (item, context) => centsEditorValue(item.line_total_ht_cents ?? null, context.currency),
  },
};

function descriptorOf(item: EstimateItem, columnKey: string, context: EstimateGridCellContext): ColumnDescriptor | null {
  // A section only has its title; every other key belongs to lines.
  if (item.item_type === "section" && columnKey !== K.title) return null;
  if (context.hideWorkshop && usesStandardLabor(item, context.isV3)) {
    if (columnKey === K.hMoChantier) return COLUMN_DESCRIPTORS[K.hMo];
    if (columnKey === K.laborRoleChantier) return COLUMN_DESCRIPTORS[K.laborRole];
    if (columnKey === K.kMoChantier) return COLUMN_DESCRIPTORS[K.kMo];
  }
  return COLUMN_DESCRIPTORS[columnKey] ?? null;
}

export function readEstimateGridCellText(
  item: EstimateItem,
  columnKey: string,
  context: EstimateGridCellContext,
): string {
  return descriptorOf(item, columnKey, context)?.read(item, context) ?? "";
}

/** Drops the fields that already hold the wanted value: an unchanged cell is not a write. */
function keepChangedFields(item: EstimateItem, patch: ItemPatch): ItemPatch | null {
  const record = item as unknown as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  let hasChange = false;
  for (const [field, value] of Object.entries(patch)) {
    if ((record[field] ?? null) === (value ?? null)) continue;
    changed[field] = value;
    hasChange = true;
  }
  return hasChange ? (changed as ItemPatch) : null;
}

type ItemLookup = (rowId: string) => EstimateItem | undefined;

type PlanCell = { rowId: string; columnKey: string };

function createPlan(): EstimateGridWritePlan {
  return { writes: [], rejected: [], readOnlyCount: 0 };
}

function pushResult(
  plan: EstimateGridWritePlan,
  cell: PlanCell,
  item: EstimateItem,
  result: ParseResult,
  context: EstimateGridCellContext,
  source: string | EstimateItem = "",
) {
  if (!result.ok) {
    plan.rejected.push({ ...cell, message: result.message });
    return;
  }
  if (context.formulas) {
    const field = formulaFields.find((name) => Object.hasOwn(result.patch, name));
    if (field) {
      // A compact labour column can map to different fields on source and target.
      const original = typeof source === "string" ? null
        : descriptorOf(source, cell.columnKey, context)?.fields?.(context)[0];
      const sourceField = formulaFields.find((name) => name === original) ?? field;
      const text = typeof source === "string" ? source : context.formulas.lookup(source, sourceField) ?? "";
      (plan.formulas ??= []).push({ id: item.id, field, text });
    }
  }
  const patch = keepChangedFields(item, result.patch);
  if (!patch) return;
  plan.writes.push({
    itemId: item.id,
    ...cell,
    patch,
    ...(result.legacyUnitDraft === undefined ? {} : { legacyUnitDraft: result.legacyUnitDraft }),
  });
}

function writeText(
  plan: EstimateGridWritePlan,
  cell: PlanCell,
  text: string,
  getItem: ItemLookup,
  context: EstimateGridCellContext,
) {
  const item = getItem(cell.rowId);
  if (!item) return;
  const descriptor = descriptorOf(item, cell.columnKey, context);
  if (!descriptor) return;
  const refusal = descriptor.writeRefusal?.(context);
  if (refusal) {
    plan.rejected.push({ ...cell, message: refusal });
    return;
  }
  if (!descriptor.parse) {
    plan.readOnlyCount += 1;
    return;
  }
  pushResult(plan, cell, item, descriptor.parse(text, item, context), context, text);
}

/**
 * « Suppr » on the selection: every input cell goes back to its empty value.
 * A designation goes back to the name the editor gives an empty one.
 */
export function planEstimateGridClear(
  selection: GridSelection,
  getItem: ItemLookup,
  context: EstimateGridCellContext,
): EstimateGridWritePlan {
  const plan = createPlan();
  for (const row of selection.rows) {
    for (const columnKey of row.columnKeys) {
      const cell = { rowId: row.rowId, columnKey };
      const item = getItem(row.rowId);
      if (!item) continue;
      const descriptor = descriptorOf(item, columnKey, context);
      if (!descriptor) continue;
      const cleared = descriptor.clear?.(item, context);
      if (cleared) {
        pushResult(plan, cell, item, cleared, context);
        continue;
      }
      if (!descriptor.parse) {
        plan.readOnlyCount += 1;
        continue;
      }
      // An emptied designation takes the editor's default name, as when it is typed empty.
      pushResult(plan, cell, item, descriptor.parse("", item, context), context);
    }
  }
  return plan;
}

/**
 * Ctrl+D. On a range, the first row of each column is copied down the range.
 * On a single cell, the nearest row above that has the column is copied.
 * Stored inputs are copied as they are: no text round trip, no lost decimal.
 * A line is filled from a line and a section title from a section title.
 */
export function planEstimateGridFillDown(
  selection: GridSelection,
  rows: readonly SpreadsheetNavigationRow[],
  getItem: ItemLookup,
  context: EstimateGridCellContext,
): EstimateGridWritePlan {
  const plan = createPlan();

  const copyInto = (source: EstimateItem, target: EstimateItem, cell: PlanCell) => {
    const descriptor = descriptorOf(target, cell.columnKey, context);
    const sourceDescriptor = descriptorOf(source, cell.columnKey, context);
    if (!descriptor || !sourceDescriptor) return;
    const writeRefusal = descriptor.writeRefusal?.(context);
    if (writeRefusal) {
      plan.rejected.push({ ...cell, message: writeRefusal });
      return;
    }
    if (!descriptor.parse || !descriptor.fields) {
      plan.readOnlyCount += 1;
      return;
    }
    const refusal = sourceDescriptor.fillRefusal?.(source, context);
    if (refusal) {
      plan.rejected.push({ ...cell, message: refusal });
      return;
    }
    if (cell.columnKey === K.kFo) {
      pushResult(plan, cell, target, descriptor.parse(sourceDescriptor.read(source, context), target, context), context, source);
      return;
    }
    const sourceRecord = source as unknown as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    const sourceFields = sourceDescriptor.fields?.(context);
    descriptor.fields(context).forEach((field, index) => {
      patch[field] = sourceRecord[sourceFields?.[index] ?? field] ?? null;
    });
    const legacyUnitDraft =
      cell.columnKey === K.unit && !context.isV3 ? sourceDescriptor.read(source, context) : undefined;
    if (legacyUnitDraft !== undefined) patch.description = legacyUnitDraft.trim() || null;
    pushResult(plan, cell, target, ok(patch as ItemPatch, legacyUnitDraft), context, source);
  };

  if (selection.rows.length > 1) {
    for (const columnKey of selection.columnKeys) {
      const column = selection.rows.filter((row) => row.columnKeys.includes(columnKey));
      const source = column[0] ? getItem(column[0].rowId) : undefined;
      if (!source) continue;
      for (const row of column.slice(1)) {
        const target = getItem(row.rowId);
        if (target && target.item_type === source.item_type) {
          copyInto(source, target, { rowId: row.rowId, columnKey });
        }
      }
    }
    return plan;
  }

  const activeIndex = rows.findIndex((row) => row.rowId === selection.active.rowId);
  const target = getItem(selection.active.rowId);
  if (activeIndex < 0 || !target) return plan;
  for (const columnKey of selection.columnKeys) {
    for (let index = activeIndex - 1; index >= 0; index -= 1) {
      if (!rows[index].columnKeys.includes(columnKey)) continue;
      const source = getItem(rows[index].rowId);
      if (!source || source.item_type !== target.item_type) continue;
      copyInto(source, target, { rowId: selection.active.rowId, columnKey });
      break;
    }
  }
  return plan;
}

/**
 * A cell on the clipboard. A text that starts with a quote would be read back
 * as a quoted cell and lose its quotes: it is quoted, its quotes doubled.
 */
function toClipboardCell(text: string) {
  const flat = text.replace(/[\t\r\n]+/g, " ");
  return flat.startsWith('"') ? `"${flat.replace(/"/g, '""')}"` : flat;
}

/** Tab-separated text of the selection, one line per row, as a spreadsheet expects it. */
export function serializeEstimateGridSelection(
  selection: GridSelection,
  getItem: ItemLookup,
  context: EstimateGridCellContext,
): string {
  return selection.rows
    .map((row) => {
      const item = getItem(row.rowId);
      return selection.columnKeys
        .map((columnKey) =>
          item && row.columnKeys.includes(columnKey)
            ? toClipboardCell(readEstimateGridCellText(item, columnKey, context))
            : "",
        )
        .join("\t");
    })
    .join("\n");
}

/**
 * Clipboard text as a matrix. Spreadsheets end the block with a line break and
 * quote the cells that hold a tab, a line break or a quote.
 */
export function parseClipboardMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let index = 0;
  const source = text.replace(/\r\n?/g, "\n");

  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };

  while (index < source.length) {
    const char = source[index];
    if (char === '"' && cell === "") {
      // Quoted cell: read up to the closing quote, « "" » is a literal quote.
      let end = index + 1;
      let value = "";
      let closed = false;
      while (end < source.length) {
        if (source[end] === '"') {
          if (source[end + 1] === '"') {
            value += '"';
            end += 2;
            continue;
          }
          closed = true;
          break;
        }
        value += source[end];
        end += 1;
      }
      const after = source[end + 1];
      if (closed && (after === undefined || after === "\t" || after === "\n")) {
        cell = value;
        index = end + 1;
        continue;
      }
    }
    if (char === "\t") endCell();
    else if (char === "\n") endRow();
    else cell += char;
    index += 1;
  }
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

/**
 * Ctrl+V on cells.
 * - One value: every cell of the selection takes it.
 * - A block: laid from the top-left cell of the selection, downwards over the
 *   rows that have the column, rightwards in display order; repeated to fill a
 *   selection that is a whole multiple of the block. What falls off the grid is dropped.
 */
export function planEstimateGridPaste(
  selection: GridSelection,
  matrix: readonly (readonly string[])[],
  rows: readonly SpreadsheetNavigationRow[],
  getItem: ItemLookup,
  context: EstimateGridCellContext,
): EstimateGridWritePlan {
  const plan = createPlan();
  const blockHeight = matrix.length;
  const blockWidth = matrix.reduce((width, line) => Math.max(width, line.length), 0);
  if (blockHeight === 0 || blockWidth === 0) return plan;

  if (blockHeight === 1 && blockWidth === 1) {
    for (const row of selection.rows) {
      for (const columnKey of row.columnKeys) {
        writeText(plan, { rowId: row.rowId, columnKey }, matrix[0][0] ?? "", getItem, context);
      }
    }
    return plan;
  }

  const anchorRowId = selection.rows[0]?.rowId ?? selection.active.rowId;
  const anchorColumnKey = selection.columnKeys[0] ?? selection.active.columnKey;
  const anchorRowIndex = rows.findIndex((row) => row.rowId === anchorRowId);
  if (anchorRowIndex < 0) return plan;

  const selectionHeight = selection.rows.length;
  const selectionWidth = selection.columnKeys.length;
  const repeatsDown =
    selection.isRange && selectionHeight % blockHeight === 0 ? selectionHeight / blockHeight : 1;
  const repeatsRight =
    selection.isRange && selectionWidth % blockWidth === 0 ? selectionWidth / blockWidth : 1;

  const targetRows = rows
    .slice(anchorRowIndex)
    .filter((row) => row.columnKeys.includes(anchorColumnKey))
    .slice(0, blockHeight * repeatsDown);
  // Columns follow the widest row that receives the block: a section on the
  // first row only has its title, the lines under it have every column.
  const columnSource = targetRows.reduce<SpreadsheetNavigationRow | undefined>(
    (widest, row) => (!widest || row.columnKeys.length > widest.columnKeys.length ? row : widest),
    undefined,
  );
  if (!columnSource) return plan;
  const anchorColumnIndex = columnSource.columnKeys.indexOf(anchorColumnKey);

  for (let rowOffset = 0; rowOffset < blockHeight * repeatsDown; rowOffset += 1) {
    const targetRow = targetRows[rowOffset];
    if (!targetRow) break;
    const line = matrix[rowOffset % blockHeight];
    for (let columnOffset = 0; columnOffset < blockWidth * repeatsRight; columnOffset += 1) {
      const columnKey = columnSource.columnKeys[anchorColumnIndex + columnOffset];
      if (!columnKey) break;
      if (!targetRow.columnKeys.includes(columnKey)) continue;
      writeText(
        plan,
        { rowId: targetRow.rowId, columnKey },
        line[columnOffset % blockWidth] ?? "",
        getItem,
        context,
      );
    }
  }
  return plan;
}

/** Several cells of one line become one patch: one write per line. */
export function groupEstimateGridWrites(writes: readonly EstimateGridCellWrite[]) {
  const byItemId = new Map<string, { itemId: string; patch: ItemPatch; legacyUnitDraft?: string }>();
  for (const write of writes) {
    const current = byItemId.get(write.itemId);
    byItemId.set(write.itemId, {
      itemId: write.itemId,
      patch: { ...current?.patch, ...write.patch },
      ...(write.legacyUnitDraft !== undefined
        ? { legacyUnitDraft: write.legacyUnitDraft }
        : current?.legacyUnitDraft !== undefined
          ? { legacyUnitDraft: current.legacyUnitDraft }
          : {}),
    });
  }
  return [...byItemId.values()];
}

/** One sentence for what a paste, a fill or a clear left untouched; null when everything went in. */
export function describeEstimateGridPlanLeftovers(plan: EstimateGridWritePlan): string | null {
  const parts: string[] = [];
  if (plan.rejected.length > 0) {
    parts.push(
      plan.rejected.length === 1
        ? plan.rejected[0].message
        : `${plan.rejected.length} cellules ont gardé leur valeur : ${plan.rejected[0].message}`,
    );
  }
  if (plan.readOnlyCount > 0) {
    parts.push(
      plan.readOnlyCount === 1
        ? "Une cellule calculée n'a pas été modifiée."
        : `${plan.readOnlyCount} cellules calculées n'ont pas été modifiées.`,
    );
  }
  return parts.length > 0 ? parts.join(" ") : null;
}
