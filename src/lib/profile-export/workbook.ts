import "server-only";

import { Workbook } from "exceljs";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { payloadTooLarge } from "@/lib/http/api-response";
import { readAllRows, type CompleteRowsQuery } from "@/lib/supabase/read-all";
import type { FileInfo, Option } from "./selection";

export type Context = AuthenticatedTenantContext & {
  has: (option: Option) => boolean;
};
/** `read` gives null for the file of an unfinished quote. */
export type Output = FileInfo & { read: () => Promise<Uint8Array | null> };
export type Sheet = {
  title: string;
  headers: string[];
  rows: (string | number | boolean | null | undefined)[][];
};

export async function rows<T>(read: () => CompleteRowsQuery<T, unknown>): Promise<T[]> {
  const result = await readAllRows(read, { pageSize: 1000 });
  if (result.error || !result.data) throw new Error("Lecture incomplète.");
  return result.data;
}

export const price = (cents: number | null) => cents === null ? null : cents / 100;

/** Only scalar values reach Excel. Formula-looking text stays a literal string. */
export async function workbook(sheets: Sheet[]) {
  const book = new Workbook();
  for (const { title, headers, rows } of sheets) {
    if (rows.length >= 1_048_576) throw payloadTooLarge("Ce tableau dépasse la capacité d’Excel.");
    const sheet = book.addWorksheet(title, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = headers.map(header => ({ header, width: Math.min(48, Math.max(header.length + 5, 20)) }));
    const first = sheet.getRow(1);
    first.font = { bold: true, color: { argb: "FFFFFFFF" } };
    first.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A5F" } };
    first.height = 21;
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
    for (const values of rows) {
      if (values.some(value => typeof value === "string" && value.length > 32767)) {
        throw payloadTooLarge("Un texte dépasse la capacité d’une cellule Excel.");
      }
      sheet.addRow(values);
    }
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}

export function excel(name: string, detail: string, load: () => Promise<Sheet[]>): Output {
  return { name: name + ".xlsx", detail, read: async () => workbook(await load()) };
}

export function textFile(name: string, detail: string, load: () => Promise<string>): Output {
  return { name, detail, read: async () => new TextEncoder().encode(await load()) };
}
