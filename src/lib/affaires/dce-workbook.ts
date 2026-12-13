import "server-only";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
import { Worker } from "node:worker_threads";
import { zipSync } from "fflate";
import { readXlsxArchiveWithinBudget } from "./intake-office-archive";
import type { SheetPreview } from "./dce-preview";

export const WORKBOOK_INPUT_LIMIT = 16 * 1024 ** 2;
export const SAMPLE_ROWS = 256;
export type SampleSheet = {
  name: string;
  state: "read" | "hidden" | "missing";
  truncated: boolean;
  uncached: boolean;
  rows: SheetPreview["rows"];
};

// Preview reads one sheet. Classification samples each visible sheet in the same worker. Huge declared ranges must never drive an allocation.
// Only inert strings leave this worker, including for cells without a saved formula result.
const program = String.raw`
const { workerData, parentPort } = require("node:worker_threads");
const { bytes, sheet } = workerData;
const XLSX = require("xlsx");
const survey = sheet === null;
const book = XLSX.read(bytes, { type: "array", sheets: survey ? undefined : sheet,
  sheetRows: survey ? workerData.sampleRows : 5000,
  cellHTML: false, bookVBA: false, cellText: true, sheetStubs: survey });
const names = book.SheetNames;
if (!names.length || names.length > 256 || names.some(n => n.length > 255) || (!survey && !book.Sheets[names[sheet]])) {
  throw Error("sheet");
}
if (survey) {
  // Share one preview budget across the book, reserving room for later tabs.
  // Read actual cells, never walk !ref (often padded to XFD1048576).
  const samples = names.map((name, i) => {
    const ws = book.Sheets[name];
    const state = book.Workbook?.Sheets?.[i]?.Hidden ? "hidden" : !ws || ws["!type"] ? "missing" : "read";
    return { name, state, rows: [], truncated: false, uncached: false };
  });
  let remaining = samples.filter(s => s.state === "read").length;
  let cells = 40000, chars = 400000, rows = 5000;
  for (const sample of samples) {
    if (sample.state !== "read") continue;
    const ws = book.Sheets[sample.name];
    sample.truncated = Boolean(ws["!fullref"] && ws["!fullref"] !== ws["!ref"]);
    const byRow = new Map();
    const cellLimit = Math.ceil(cells / remaining);
    const charLimit = Math.ceil(chars / remaining);
    const rowLimit = Math.ceil(rows / remaining--);
    let used = 0, length = 0;
    for (const key of Object.keys(ws)) {
      if (!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(key)) continue;
      const { r, c } = XLSX.utils.decode_cell(key);
      const cell = ws[key];
      // SheetJS also represents a missing OOXML formula cache as numeric zero.
      if ((cell.f || cell.F) && (cell.v == null || cell.v === 0 || cell.t === "z" || cell.t === "e")) { sample.uncached = true; continue; }
      const text = String(cell.w ?? cell.v ?? "").trim();
      if (!text) continue;
      if (r >= workerData.sampleRows || c >= 256 || text.length > 1024) { sample.truncated = true; continue; }
      if (used >= cellLimit || length + text.length > charLimit || (!byRow.has(r) && byRow.size >= rowLimit)) {
        sample.truncated = true;
        break;
      }
      if (!byRow.has(r)) byRow.set(r, { number: r + 1, cells: {} });
      byRow.get(r).cells[XLSX.utils.encode_col(c)] = text;
      length += text.length;
      used++;
    }
    cells -= used;
    chars -= length;
    rows -= byRow.size;
    sample.rows = Array.from(byRow.values()).sort((a,b) => a.number-b.number);
  }
  parentPort.postMessage(samples);
} else {
const ws = book.Sheets[names[sheet]];
const lines = new Map();
const used = new Set();
let characters = 0, count = 0;
let truncated = !!ws["!fullref"] && ws["!fullref"] !== ws["!ref"];
for (const key of Object.keys(ws)) {
  if (!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(key)) continue;
  const { r, c } = XLSX.utils.decode_cell(key);
  const cell = ws[key];
  const text = String(cell.w ?? cell.v ?? (cell.f ? "=" + cell.f : ""));
  if (!text.trim()) continue;
  if (r >= 5000 || (used.size >= 256 && !used.has(c))) { truncated = true; continue; }
  if (++count > 40000 || (characters += text.length) > 400000) { truncated = true; break; }
  if (!lines.has(r)) lines.set(r, { number: r + 1, cells: {} });
  const column = XLSX.utils.encode_col(c);
  lines.get(r).cells[column] = text;
  used.add(c);
}
parentPort.postMessage({kind:"excel", sheets:names, truncated,
  columns:Array.from(used).sort((a,b) => a-b).map(i => XLSX.utils.encode_col(i)),
  rows:Array.from(lines.values()).sort((a,b) => a.number-b.number) });
}
`;

export function readDceWorkbook(input: Uint8Array, sheet: number, signal: AbortSignal) {
  return parseWorkbook<SheetPreview>(input, sheet, signal);
}

// Reserve the same two slots as the interactive preview before fetching a large original.
export class WorkbookBusy extends Error {}
export class WorkbookTimeout extends Error {}

export async function sampleWorkbook(load: () => Promise<Uint8Array>, signal: AbortSignal) {
  signal.throwIfAborted();
  const release = acquireWorkbookParseSlot();
  if (!release) throw new WorkbookBusy("Lecteur Excel occupé.");
  try {
    const bytes = await load();
    try {
      return await parseWorkbook<SampleSheet[]>(bytes, null, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof WorkbookTimeout) throw error;
      return null;
    }
  } finally {
    release();
  }
}

async function parseWorkbook<T>(input: Uint8Array, sheet: number | null, signal: AbortSignal) {
  if (input.byteLength > WORKBOOK_INPUT_LIMIT) throw Error("size");
  signal.throwIfAborted();
  const buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const zip = buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;
  if (!zip && !buffer.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))) throw Error("format");
  const bytes = zip ? zipSync(readXlsxArchiveWithinBudget(buffer, "cells-only"), { level: 0 }) : input;
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(program, {
      eval: true,
      execArgv: [],
      env: {},
      workerData: { bytes, sheet, sampleRows: SAMPLE_ROWS, tracedModule: require.resolve("xlsx") },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const fail = () => finish();
    function finish(result?: T, error = Error("workbook")) {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", fail);
      clearTimeout(timer);
      void worker.terminate().then(() => (result ? resolve(result) : reject(error)), reject);
    }
    const timer = setTimeout(() => finish(undefined, new WorkbookTimeout()), 15000);
    worker.once("error", fail);
    worker.once("exit", fail);
    worker.once("messageerror", fail);
    worker.once("message", finish);
    signal.addEventListener("abort", fail, { once: true });
  });
}
