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

export const editorItemColumnsSchema = z.strictObject({
  layout: z.literal("columns-v1"),
  count: z.number().int().min(MIN_ROWS).max(MAX_ROWS),
  truths: z.array(lineTruthSchema.nullable()).min(1).max(MAX_TRUTHS).optional(),
  fields: z.object({ id: z.array(z.string().uuid()).min(MIN_ROWS).max(MAX_ROWS) }).catchall(z.union([
    z.null(), z.boolean(), z.number(), z.string().max(MAX_SHARED_LENGTH),
    z.array(z.unknown()).min(MIN_ROWS).max(MAX_ROWS),
  ])),
});

type EditorItemColumns = { layout: "columns-v1"; count: number; fields: Record<string, unknown>; truths?: unknown[] };
type Row = Record<string, unknown>;

/** Often thousands of rows have the same provenance label. Deduplicate only this
 * validated field and keep ordinary columns for long or varied descriptions. */
function indexTruths(values: unknown[]) {
  const identities = new Map<string, number>();
  const truths: unknown[] = [];
  const indexes = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) {
    const key = JSON.stringify(values[i]);
    if (key.length > MAX_TRUTH_LENGTH) return null;
    let index = identities.get(key);
    if (index === undefined) {
      if (truths.length >= MAX_TRUTHS) return null;
      index = truths.length;
      identities.set(key, index);
      truths.push(values[i]);
    }
    indexes[i] = index;
  }
  return { truths, indexes };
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
  const table = Array.isArray(fields.line_truth) && indexTruths(fields.line_truth);
  if (!table) return { layout: "columns-v1", count, fields };
  fields.line_truth = table.indexes;
  return { layout: "columns-v1", count, fields, truths: table.truths };
}

/** Return malformed inputs unchanged so the usual array contract rejects them.
 * Decoded rows still have to pass every editor check, including scope and unique IDs. */
export function unpackEditorItems(input: unknown, itemSchema: z.ZodType): unknown {
  if (!isRecord(input) || !isRecord(input.fields) || input.layout !== "columns-v1") return input;
  const keys = Object.keys(input.fields);
  if (keys.length > MAX_FIELDS || keys.some((key) => !field.test(key))) return input;
  const { count, fields, truths } = input;
  if (typeof count !== "number" || !Number.isInteger(count) || count < MIN_ROWS || count > MAX_ROWS ||
      !Array.isArray(fields.id) || fields.id.length !== count) return input;
  const columns: [string, unknown[]][] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!Array.isArray(value)) continue;
    if (value.length !== count) return input;
    columns.push([key, value]);
  }
  // Validate shared values and the shape before expanding a small packet into thousands of rows.
  const template: Row = Object.fromEntries(keys.map((key) => [key, Array.isArray(fields[key]) ? fields[key][0] : fields[key]]));
  if (truths !== undefined) {
    if (!Array.isArray(truths) || truths.length > MAX_TRUTHS || !Array.isArray(fields.line_truth) ||
        fields.line_truth.some((v) => !Number.isInteger(v) || v < 0 || v >= truths.length)) return input;
    template.line_truth = truths[fields.line_truth[0]];
  }
  if (!itemSchema.safeParse(template).success) return input;
  const parsed = editorItemColumnsSchema.safeParse(input);
  if (!parsed.success) return input;
  const dictionary = parsed.data.truths;
  if (dictionary?.some((value) => JSON.stringify(value).length > MAX_TRUTH_LENGTH)) return input;
  const rows = new Array<Row>(count);
  rows[0] = template;
  for (let i = 1; i < count; i++) {
    const row: Row = { ...template };
    for (const [key, values] of columns) row[key] = values[i];
    // The following editor parse creates a separate nested line_truth on every row.
    if (Array.isArray(truths)) row.line_truth = truths[row.line_truth as number];
    rows[i] = row;
  }
  return rows;
}
