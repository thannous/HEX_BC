import {
  PDFArray,
  PDFDocument,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFStream,
  decodePDFRawStream,
} from "pdf-lib";
import { describe, expect, it } from "vitest";

import { IDENTITY } from "@/lib/cad/geometry";
import { makeRevisionTransferPdf } from "@/lib/affaires/revision-transfer-pdf";
import type { TransferRecord } from "@/lib/affaires/revision-transfer";

describe("makeRevisionTransferPdf", () => {
  it("draws intact and review manual hand traces alongside vector rows and embeds mergeone-report-metre.json", async () => {
    const sourceDoc = await PDFDocument.create();
    sourceDoc.addPage([600, 400]);
    const sourceBytes = await sourceDoc.save();

    const record: TransferRecord = {
      schema: 1,
      source: { documentId: "doc-a", page: 1, sha256: "a".repeat(64) },
      target: { documentId: "doc-b", page: 1, sha256: "b".repeat(64) },
      alignment: IDENTITY,
      comparison_px: [600, 400],
      rows: [
        {
          itemId: "d0000000-0000-4000-8000-000000000001",
          answerId: "ans-1",
          label: "Réseau vectoriel",
          quantity: 10,
          unit: "m",
          geometryId: "geom-1",
          shape: {
            lines: [
              [
                [0.1, 0.1],
                [0.3, 0.1],
              ],
            ],
            polygons: [],
          },
          review: null,
        },
        {
          itemId: "d0000000-0000-4000-8000-000000000002",
          answerId: "",
          label: "Collecteur tracé à la main",
          quantity: 14.25,
          unit: "m",
          geometryId: null,
          shape: {
            lines: [
              [
                [0.2, 0.2],
                [0.6, 0.2],
              ],
            ],
            polygons: [],
          },
          review: null,
          sourceKind: "hand_trace",
          traceId: "e0000000-0000-4000-8000-000000000001",
        },
        {
          itemId: "d0000000-0000-4000-8000-000000000003",
          answerId: "",
          label: "Local technique modifié",
          quantity: 22.5,
          unit: "m²",
          geometryId: null,
          shape: {
            lines: [],
            polygons: [
              [
                [
                  [0.4, 0.4],
                  [0.7, 0.4],
                  [0.7, 0.7],
                  [0.4, 0.7],
                  [0.4, 0.4],
                ],
              ],
            ],
          },
          review: "Modification sur le tracé ou dans la zone.",
          sourceKind: "hand_trace",
          traceId: "e0000000-0000-4000-8000-000000000002",
        },
      ],
    };

    const output = await makeRevisionTransferPdf(sourceBytes, record);
    expect(output.byteLength).toBeGreaterThan(sourceBytes.byteLength);

    const parsed = await PDFDocument.load(output);
    expect(parsed.getPageCount()).toBe(1);

    // Inspect embedded attachment `mergeone-report-metre.json`
    const names = parsed.catalog.lookup(PDFName.of("Names"), PDFDict);
    const embeddedFiles = names.lookup(PDFName.of("EmbeddedFiles"), PDFDict);
    const namesArray = embeddedFiles.lookup(PDFName.of("Names"), PDFArray);
    const firstEntry = namesArray.get(0);
    const attachmentName =
      firstEntry instanceof PDFHexString ? firstEntry.decodeText() : String(firstEntry);
    expect(attachmentName).toBe("mergeone-report-metre.json");

    // Extract the embedded JSON stream and verify page streams contain green (intact) & orange (review) strokes
    let embeddedJson: TransferRecord | null = null;
    let combinedContent = "";
    for (const [, object] of parsed.context.enumerateIndirectObjects()) {
      if (object instanceof PDFStream) {
        try {
          const decoded = new TextDecoder().decode(decodePDFRawStream(object as never).decode());
          if (decoded.startsWith('{"schema":1')) {
            embeddedJson = JSON.parse(decoded) as TransferRecord;
          } else {
            combinedContent += decoded;
          }
        } catch {
          // Non-UTF8 stream
        }
      }
    }

    expect(combinedContent).toContain("0.02 0.45 0.3 RG");
    expect(combinedContent).toContain("0.82 0.31 0.04 RG");
    expect(embeddedJson).not.toBeNull();
    expect(embeddedJson?.rows).toHaveLength(3);
    expect(embeddedJson?.rows[1]).toMatchObject({
      sourceKind: "hand_trace",
      traceId: "e0000000-0000-4000-8000-000000000001",
      review: null,
    });
    expect(embeddedJson?.rows[2]).toMatchObject({
      sourceKind: "hand_trace",
      traceId: "e0000000-0000-4000-8000-000000000002",
      review: "Modification sur le tracé ou dans la zone.",
    });
  });
});
