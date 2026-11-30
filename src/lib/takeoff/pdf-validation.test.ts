import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import {
  inspectTakeoffPdfBytes,
  validateTakeoffPdfUploadMetadata,
} from "@/lib/takeoff/pdf-validation";

describe("pdf-validation", () => {
  it("validates upload metadata without requiring pdf-lib parsing", () => {
    expect(
      validateTakeoffPdfUploadMetadata({
        fileName: "plan-rdc.pdf",
        mimeType: "application/octet-stream",
        fileSizeBytes: 1024,
        maxFileSizeBytes: 10_000,
        maxFileSizeLabel: "10 Ko",
      })
    ).toEqual({
      valid: true,
      normalizedMimeType: "application/pdf",
    });

    expect(
      validateTakeoffPdfUploadMetadata({
        fileName: "plan-rdc.png",
        mimeType: "image/png",
        fileSizeBytes: 1024,
        maxFileSizeBytes: 10_000,
        maxFileSizeLabel: "10 Ko",
      })
    ).toMatchObject({
      valid: false,
      reason: "unsupported",
    });
  });

  it("lazily loads pdf-lib inside inspectTakeoffPdfBytes to count pages and reject corrupted bytes", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    const bytes = await pdf.save();
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;

    await expect(inspectTakeoffPdfBytes(buffer)).resolves.toEqual({
      valid: true,
      pageCount: 2,
    });

    const corruptedBytes = new TextEncoder().encode("not-a-valid-pdf");
    const corrupted = corruptedBytes.buffer.slice(
      corruptedBytes.byteOffset,
      corruptedBytes.byteOffset + corruptedBytes.byteLength
    ) as ArrayBuffer;
    await expect(inspectTakeoffPdfBytes(corrupted)).resolves.toMatchObject({
      valid: false,
      reason: "corrupted",
    });
  });
});
