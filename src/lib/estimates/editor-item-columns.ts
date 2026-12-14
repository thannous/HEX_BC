import { z } from "zod";
import { isRecord } from "@/lib/value-guards";
import { lineTruthSchema } from "./editor-line-truth-schema";

export const EDITOR_COLUMNS_MEDIA_TYPE = "application/vnd.mergeone.estimate-columns-v1+json";

/** Browsers and older clients sending a wildcard alone keep the ordinary snapshot. */
export function acceptsEditorColumns(accept: string | null): boolean {
  let compact = 0;
  let json = -1;
  let application = -1;
  let wildcard = -1;
  for (const range of accept?.toLowerCase().split(",") ?? []) {
    const [type, ...params] = range.trim().split(/\s*;\s*/);
    if (type !== EDITOR_COLUMNS_MEDIA_TYPE && type !== "application/json" && type !== "application/*" && type !== "*/*") continue;
    if (params.length && (params.length !== 1 || !/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(params[0]))) continue;
    const weight = params.length ? Number(params[0].slice(2)) : 1;
    if (type === EDITOR_COLUMNS_MEDIA_TYPE) compact = Math.max(compact, weight);
    else if (type === "application/json") json = Math.max(json, weight);
    else if (type === "application/*") application = Math.max(application, weight);
    else wildcard = Math.max(wildcard, weight);
  }
  // A more specific range overrides the wildcard even when its weight is zero.
  const ordinary = json >= 0 ? json : application >= 0 ? application : wildcard;
  return compact > 0 && compact >= ordinary;
}

const MIN_ROWS = 128;
const MAX_ROWS = 10_000;
const MAX_FIELDS = 96;
const MAX_SHARED_LENGTH = 256;
const MAX_TRUTHS = 64;
const MAX_TRUTH_LENGTH = 1024;
const field = /^(?!constructor$|prototype$)[a-z][a-z0-9_]{0,62}$/;

const MAX_LABELS = 192;
const labels = z.array(z.string().max(MAX_SHARED_LENGTH).nullable()).min(1).max(MAX_LABELS).optional();
const dictionaries = z.strictObject({
  created_at: labels, updated_at: labels, parent_id: labels,
  line_nature: labels, labor_role_id: labels, pricing_status: labels,
  line_truth: z.array(lineTruthSchema.nullable()).min(1).max(MAX_TRUTHS).optional(),
});

export const editorItemColumnsSchema = z.strictObject({
  layout: z.literal("columns-v1"),
  count: z.number().int().min(MIN_ROWS).max(MAX_ROWS),
  dictionaries: dictionaries.optional(),
  fields: z.object({ id: z.array(z.string().uuid()).min(MIN_ROWS).max(MAX_ROWS) }).catchall(z.union([
    z.null(), z.boolean(), z.number(), z.string().max(MAX_SHARED_LENGTH),
    z.array(z.unknown()).min(MIN_ROWS).max(MAX_ROWS),
  ])),
});

type Row = Record<string, unknown>;
type EditorItemColumns = { layout: "columns-v1"; count: number; fields: Row; dictionaries?: Record<string, unknown[]> };

/** Only index short, repetitive labels or line provenance. Keep plain columns
 * for varied values, unbounded fields and all user metadata. */
function indexValues(values: unknown[], provenance: boolean) {
  const identities = new Map<string | null, number>();
  const entries: unknown[] = [];
  const indexes = new Array<number>(values.length);
  const limit = Math.min(provenance ? MAX_TRUTHS : MAX_LABELS, values.length / 8);
  for (let i = 0; i < values.length; i++) {
    const key = provenance ? JSON.stringify(values[i]) : values[i];
    if (key !== null && (typeof key !== "string" || key.length > (provenance ? MAX_TRUTH_LENGTH : MAX_SHARED_LENGTH))) return null;
    let index = identities.get(key);
    if (index === undefined) {
      if (entries.length >= limit) return null;
      index = entries.length;
      identities.set(key, index);
      entries.push(values[i]);
    }
    indexes[i] = index;
  }
  return { entries, indexes };
}

/** Called after the full snapshot has passed the editor contract. Fall back to
 * ordinary JSON on small or irregular lists, including missing optional fields. */
export function packEditorItems(rows: readonly Row[]): EditorItemColumns | null {
  const count = rows.length;
  if (count < MIN_ROWS || count > MAX_ROWS) return null;
  const keys = Object.keys(rows[0]);
  if (!keys.includes("id") || keys.length > MAX_FIELDS || keys.some((key) => !field.test(key))) return null;
  for (let i = 1; i < count; i++) {
    const next = Object.keys(rows[i]);
    if (next.length !== keys.length) return null;
    for (let j = 0; j < keys.length; j++) if (keys[j] !== next[j]) return null;
  }
  const fields: EditorItemColumns["fields"] = {};
  for (const key of keys) {
    const first = rows[0][key];
    if (first === undefined) {
      if (rows.some((row) => row[key] !== undefined)) return null;
      continue;
    }
    // Only primitives can stand for an entire column. Never share user metadata.
    if (key !== "id" && (first === null || typeof first === "number" || typeof first === "boolean" ||
        (typeof first === "string" && first.length <= MAX_SHARED_LENGTH)) && rows.every((row) => row[key] === first)) {
      fields[key] = first;
      continue;
    }
    const values = new Array<unknown>(count);
    for (let i = 0; i < count; i++) {
      const value = rows[i][key];
      if (value === undefined) return null;
      values[i] = value;
    }
    fields[key] = values;
  }
  const packet: EditorItemColumns = { layout: "columns-v1", count, fields };
  for (const key of Object.keys(dictionaries.shape)) {
    const values = fields[key];
    const column = Array.isArray(values) && indexValues(values, key === "line_truth");
    if (column) {
      fields[key] = column.indexes;
      (packet.dictionaries ??= {})[key] = column.entries;
    }
  }
  return packet;
}

/** Validate invariant fields once and varying fields with their original schemas.
 * Only flat, independent item fields are eligible for this transport. Scope and
 * uniqueness checks remain on the full response, after decoding. */
export function parseEditorItemColumns<T extends z.ZodObject>(input: unknown, itemSchema: T): z.output<T>[] | null {
  if (!isRecord(input) || !isRecord(input.fields) || input.layout !== "columns-v1") return null;
  const keys = Object.keys(input.fields);
  if (keys.length > MAX_FIELDS || keys.some((key) => !field.test(key))) return null;
  const { count, fields } = input;
  if (typeof count !== "number" || !Number.isInteger(count) || count < MIN_ROWS || count > MAX_ROWS ||
      !Array.isArray(fields.id) || fields.id.length !== count) return null;
  for (const value of Object.values(fields)) {
    if (Array.isArray(value) && value.length !== count) return null;
  }
  const parsed = editorItemColumnsSchema.safeParse(input);
  if (!parsed.success) return null;
  const tables: Record<string, unknown[] | undefined> = parsed.data.dictionaries ?? {};
  if (tables.line_truth?.some((value) => JSON.stringify(value).length > MAX_TRUTH_LENGTH)) return null;
  for (const [key, table] of Object.entries(tables)) {
    const indexes = fields[key];
    if (!table || !Array.isArray(indexes) || indexes.some((v) => !Number.isInteger(v) || v < 0 || v >= table.length)) return null;
  }
  // Validate all mandatory fields, defaults and shared scalar values on a real
  // row before allocating a large output from a small packet.
  const template: Row = {};
  const columns: [string, unknown[]][] = [];
  for (const key of keys) {
    const values = fields[key];
    if (!Array.isArray(values)) {
      template[key] = values;
      continue;
    }
    const table = tables[key];
    template[key] = table ? table[values[0]] : values[0];
    columns.push([key, values]);
  }
  const first = itemSchema.safeParse(template);
  if (!first.success) return null;
  const truths = parsed.data.dictionaries?.line_truth;
  for (const column of columns) {
    const [key, values] = column;
    if (key === "line_truth" && truths) {
      // Each row owns its nested UI state, even for equal provenance.
      column[1] = values.map((value) => {
        const truth = truths[value as number];
        return truth && {
          ...truth, source: { ...truth.source }, qtyStatus: { ...truth.qtyStatus }, confidence: { ...truth.confidence },
        };
      });
    } else if (key !== "id" && Object.hasOwn(itemSchema.shape, key)) {
      const table = tables[key];
      const cells = z.array(itemSchema.shape[key]).safeParse(table ?? values);
      if (!cells.success) return null;
      column[1] = table ? values.map((v) => cells.data[v as number]) : cells.data;
    }
  }
  const rows = new Array<z.output<T>>(count);
  rows[0] = first.data;
  for (let i = 1; i < count; i++) {
    const row: Row = { ...first.data };
    for (let j = 0; j < columns.length; j++) row[columns[j][0]] = columns[j][1][i];
    rows[i] = row as z.output<T>;
  }
  return rows;
}
