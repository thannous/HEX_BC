// exceljs 4.4.0 reads a workbook as a stream through unzipper: stream.xlsx.WorkbookReader pipes
// the file into unzipper.Parse({ forceStream: true }) and reads each entry's path, data and
// autodrain(). package.json overrides that unzipper past GHSA-2756-j7rr-9464 (Zip Slip in
// Extract, patched in 0.12.4), two minor lines above the ^0.10.11 exceljs declares (issue #1106).
// MergeOne reads with xlsx.load (JSZip) and writes with stream.xlsx.WorkbookWriter (archiver),
// but require("exceljs") loads the reader, and so unzipper, in every route that uses it.
//
// The workbooks below are fictional and built here, in both layouts Parse meets: entries of
// known size (xlsx.writeBuffer, JSZip) and entries closed by a data descriptor (WorkbookWriter,
// archiver), fed in small chunks so that records straddle them.
//
// The streamed reader is fragile with unzipper 0.10 as with 0.12, more often with 0.12: a file
// cut short inside a worksheet can leave it waiting (exceljs does not pass the zip's FILE_ENDED
// to the entry it reads), and a small workbook handed over in one chunk can end before its last
// entry, xl/workbook.xml, is read (Parse emits "end" once its input finishes). Read uploads with
// xlsx.load, or bound and chunk a streamed read.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { PassThrough, Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { stream, Workbook } from "exceljs";
import { describe, expect, it } from "vitest";

type Sheets = Record<string, unknown[][]>;

const root = fileURLToPath(new URL("../..", import.meta.url));
const exceljsRequire = createRequire(createRequire(path.join(root, "package.json")).resolve("exceljs"));

const LOTS: Sheets = {
  "Lot 01 Plomberie": [
    ["Poste", "Désignation", "Unité", "Quantité", "PU HT"],
    ...Array.from({ length: 1500 }, (_, index) => [
      `1.${index + 1}`, `Tube cuivre fictif Ø${12 + (index % 6) * 2} — tronçon ${index + 1}`, "ml", index + 0.5, 12.75,
    ]),
  ],
  "Lot 02 Électricité": [
    ["Poste", "Désignation", "Unité", "Quantité", "PU HT"],
    ["2.1", "Prise 2P+T fictive", "U", 24, 18.4],
    ["2.2", "Tableau fictif", "Ens", 1, 640],
  ],
};

function fill(workbook: Workbook) {
  for (const [name, rows] of Object.entries(LOTS)) {
    const worksheet = workbook.addWorksheet(name);
    for (const row of rows) worksheet.addRow(row).commit();
  }
}

async function writeWithJsZip() {
  const workbook = new Workbook();
  fill(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function writeWithArchiver() {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk));
  const workbook = new stream.xlsx.WorkbookWriter({ stream: output, useSharedStrings: true });
  fill(workbook);
  await workbook.commit();
  return Buffer.concat(chunks);
}

async function readStreamed(bytes: Buffer): Promise<Sheets> {
  const chunks = Array.from({ length: Math.ceil(bytes.length / 1024) }, (_, index) => bytes.subarray(index * 1024, (index + 1) * 1024));
  const reader = new stream.xlsx.WorkbookReader(Readable.from(chunks), { worksheets: "emit", sharedStrings: "cache" });
  const sheets: Sheets = {};
  for await (const worksheet of reader) {
    const rows: unknown[][] = [];
    for await (const row of worksheet) rows.push((row.values as unknown[]).slice(1));
    sheets[(worksheet as unknown as { name: string }).name] = rows;
  }
  return sheets;
}

/** Negative, zero or positive, like a sort comparator, for x.y.z versions. */
function compareVersions(left: string, right: string) {
  const [a, b] = [left, right].map((text) => text.split(".").map(Number));
  const index = a.findIndex((part, position) => part !== b[position]);
  return index === -1 ? 0 : a[index] - b[index];
}

describe("exceljs on the overridden unzipper", () => {
  it("resolves the unzipper that package.json pins, past GHSA-2756-j7rr-9464", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const pinned: string = manifest.overrides.exceljs.unzipper;
    const resolved = JSON.parse(fs.readFileSync(path.join(path.dirname(exceljsRequire.resolve("unzipper")), "package.json"), "utf8"));
    expect([resolved.name, resolved.version]).toEqual(["unzipper", pinned]);
    expect(compareVersions(pinned, "0.12.4")).toBeGreaterThanOrEqual(0);
  });

  it.each([["JSZip (entries of known size)", writeWithJsZip], ["archiver (data descriptors)", writeWithArchiver]])(
    "streams back every cell of a workbook written by %s",
    async (_, write) => {
      expect(await readStreamed(await write())).toEqual(LOTS);
    }
  );

  it("rejects a file that is not a zip, and compressed data that does not inflate", async () => {
    await expect(readStreamed(Buffer.from("Devis fictif, pas un classeur"))).rejects.toThrow(/invalid signature/);
    const damaged = await writeWithJsZip();
    damaged.fill(0x41, 200, 400);
    await expect(readStreamed(damaged)).rejects.toThrow(/invalid distance/);
  });
});
