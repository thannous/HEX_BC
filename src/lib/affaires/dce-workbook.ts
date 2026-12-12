import "server-only";
import { Worker } from "node:worker_threads";
import { zipSync } from "fflate";
import { readXlsxArchiveWithinBudget } from "./intake-office-archive";
import type { SheetPreview } from "./dce-preview";

// Parse only the requested sheet. Huge declared ranges must never drive an allocation.
// Only inert strings leave this worker, including for cells without a saved formula result.
const program = String.raw`
const { workerData, parentPort } = require("node:worker_threads");
const { bytes, sheet } = workerData;
const XLSX = require("xlsx");
const book = XLSX.read(bytes, { type: "array", sheets: sheet, sheetRows: 5000,
  cellHTML: false, bookVBA: false, cellText: true });
const names = book.SheetNames;
if (!names.length || names.length > 256 || names.some(n => n.length > 255) || !book.Sheets[names[sheet]]) {
  throw Error("sheet");
}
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
`;

export async function readDceWorkbook(input: Uint8Array, sheet: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const zip = buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;
  if (!zip && !buffer.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))) throw Error("format");
  const bytes = zip ? zipSync(readXlsxArchiveWithinBudget(buffer, "cells-only"), { level: 0 }) : input;
  return new Promise<SheetPreview>((resolve, reject) => {
    const worker = new Worker(program, {
      eval: true,
      execArgv: [],
      env: {},
      workerData: { bytes, sheet, tracedModule: require.resolve("xlsx") },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    let settled = false;
    const fail = () => finish();
    function finish(result?: SheetPreview) {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", fail);
      clearTimeout(timer);
      void worker.terminate().then(() => (result ? resolve(result) : reject(Error("workbook"))), reject);
    }
    const timer = setTimeout(fail, 15000);
    worker.once("error", fail);
    worker.once("exit", fail);
    worker.once("messageerror", fail);
    worker.once("message", finish);
    signal.addEventListener("abort", fail, { once: true });
  });
}
