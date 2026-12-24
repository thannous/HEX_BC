import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

import { buildClassificationFilePayload, buildSpreadsheetSnippet, createIntakeTextSnippet, validateSpreadsheetBudget } from "@/lib/affaires/intake-file-payload";

vi.mock("xlsx", async (original) => {
  const xlsx = await original<typeof import("xlsx")>();
  return { ...xlsx, read: vi.fn(xlsx.read) };
});

function toArrayBuffer(buffer: Buffer) {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer;
}

describe("affaire intake resource budgets", () => {
  it("preserves French prices, dates and identifiers in CSV files labelled as Excel", async () => {
    const payload = await buildClassificationFilePayload({
      fileName: "lots.csv",
      mimeType: "application/vnd.ms-excel",
      bytes: toArrayBuffer(Buffer.from("Poste;Unite;Qte;Prix;Date;Code\nCoude;u;2;10,00;2026-12-24;0012")),
    });
    expect(Buffer.from(payload!.data, "base64").toString("utf8")).toContain("Coude | u | 2 | 10,00 | 2026-12-24 | 0012");
  });

  it("matches the full UTF-8 decode, trim and UTF-16 cut even across fragment boundaries", async () => {
    const limit = 12_000;
    const leadingSpaces = "\ufeff\u00a0  Lot 5   \r\n";
    const cases = [
      Buffer.from(" \t\r\n\ufeff\u2003".repeat(12_000)),
      Buffer.from(leadingSpaces),
      Buffer.from("  " + "x".repeat(limit - 1) + "🏢" + "é".repeat(15_000)),
      Buffer.from("Lot 14" + " ".repeat(120_000) + "Fin"),
      Buffer.from("Lot 14" + " ".repeat(120_000)),
      Buffer.from(" ".repeat(32767) + "🏢 Éclairage lourd\n".repeat(3000)),
      Buffer.concat([Buffer.alloc(64 * 1024, 32), Buffer.from([0x61, 0x80, 0xf0, 0x9f])]),
      Buffer.concat([Buffer.alloc(32767, 32), Buffer.from([0xe2, 0x82, 0x20, 0x61, 0xff])]),
    ];
    for (const data of cases) {
      const expected = data.toString("utf8").trim().slice(0, limit);
      const encoded = Buffer.from(expected).toString("base64");
      const snippet = createIntakeTextSnippet();
      for (let i = 0; i < data.length; i += 97) snippet.write(data.subarray(i, i + 97));
      expect(snippet.finish()).toBe(Buffer.from(expected).toString("utf8"));
      for (const [fileName, mimeType] of [["relevé.csv", "text/csv"], ["lot.txt", "text/plain"], ["mail.eml", "message/rfc822"]]) {
        const payload = await buildClassificationFilePayload({ fileName, mimeType, bytes: toArrayBuffer(data) });
        expect(payload).toEqual(expected ? { data: encoded, mimeType: mimeType === "text/csv" ? mimeType : "text/plain" } : null);
      }
    }
  });

  it("stops decoding a long text once the complete excerpt is known", () => {
    const part = new Uint8Array(1024 * 1024).fill(97);
    const slices = vi.spyOn(part, "subarray");
    const snippet = createIntakeTextSnippet();
    snippet.write(part);
    snippet.write(part);
    expect(snippet.finish()).toBe("a".repeat(12_000));
    expect(slices).toHaveBeenCalledTimes(1);
    expect(slices.mock.results[0].value.byteLength).toBeLessThanOrEqual(64 * 1024);
  });

  it("only requests cells on the three excerpt sheets and still enforces the full sheet count", async () => {
    const workbook = XLSX.utils.book_new();
    const append = (i: number) => XLSX.utils.book_append_sheet(
      workbook, XLSX.utils.aoa_to_sheet([["Tube cuivre", i, "ml"]]), `Lot ${i}`
    );
    const write = () => toArrayBuffer(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    for (let i = 1; i <= 32; i++) append(i);
    await expect(buildSpreadsheetSnippet("lots.xlsx", write())).resolves.toBe([
      "Workbook: lots.xlsx", "Sheet: Lot 1", "Tube cuivre | 1 | ml",
      "Sheet: Lot 2", "Tube cuivre | 2 | ml", "Sheet: Lot 3", "Tube cuivre | 3 | ml",
    ].join("\n"));
    expect(XLSX.read).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ sheets: [0, 1, 2] }));
    append(33);
    await expect(buildSpreadsheetSnippet("lots.xlsx", write())).rejects.toThrow("32 feuilles");
  });

  it("preflights XLSX expansion metadata before SheetJS parsing", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([
        ["Code", "Description", "Qte"],
        ["A-001", "Cable cuivre", 12],
      ]),
      "DPGF"
    );
    const legitimate = Buffer.from(
      XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })
    );

    await expect(
      buildSpreadsheetSnippet(
        "dpgf.xlsx",
        toArrayBuffer(legitimate)
      )
    ).resolves.toContain("A-001");

    const malicious = Buffer.from(legitimate);
    const centralEntryOffset = malicious.indexOf(
      Buffer.from([0x50, 0x4b, 0x01, 0x02])
    );
    expect(centralEntryOffset).toBeGreaterThanOrEqual(0);
    malicious.writeUInt32LE(0x7fffffff, centralEntryOffset + 24);

    expect(() =>
      validateSpreadsheetBudget(
        "dpgf.xlsx",
        toArrayBuffer(malicious)
      )
    ).toThrow(/depasse la taille autorisee|ratio de decompression/);
    expect(() =>
      validateSpreadsheetBudget(
        "dpgf.xls",
        toArrayBuffer(malicious)
      )
    ).toThrow(/depasse la taille autorisee|ratio de decompression/);
  });
});
