import { createHash } from "node:crypto";
import { degrees, PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import * as pageModel from "@/lib/takeoff/vectors/page-model";
import { inspectRevisionScale } from "./revision-scale";

vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentPreview: vi.fn() }));

it.each(["Détail sans échelle", "Échelle 1/100 - 1/50", "Échelle 1/100 - détail 1/20", "Échelle 1/100\n1/20"])(
  "does not measure rooms or accept a single scale from %s", async (label) => {
    const doc = await PDFDocument.create();
    const sheet = doc.addPage([595.28, 841.89]);
    const [main, detail] = label.split("\n");
    sheet.drawText(main, { x: 100, y: 200, size: 10 });
    if (detail) sheet.drawText(detail, { x: 420, y: 725, size: 10 });
    sheet.drawText("Format A4", { x: 100, y: 182, size: 10 });
    const bytes = await doc.save();
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes, fileName: "plan.pdf", mimeType: "application/pdf" });
    const build = vi.spyOn(pageModel, "buildPageModel");
    try {
      expect(await inspectRevisionScale({
        projectId: crypto.randomUUID(), documentId: crypto.randomUUID(), page: 1,
        hash: createHash("sha256").update(bytes).digest("hex"),
      })).toMatchObject({ ok: true, data: { denominator: null, scaleStatus: null } });
      expect(build).not.toHaveBeenCalled();
    } finally {
      build.mockRestore();
    }
  },
);

it.each([
  [50, 0, null],
  [100, 0, 50],
  [100, 90, 50],
] as const)(
  "checks a 5 m dimension drawn over %s mm on a sheet rotated %s degrees",
  async (mm, rotation, denominator) => {
    const doc = await PDFDocument.create(),
      p = doc.addPage([595.28, 841.89]);
    p.setRotation(degrees(rotation));
    p.drawText("Echelle : 1:50", { x: 400, y: 50, size: 10 });
    p.drawText("Format A4", { x: 400, y: 32, size: 10 });
    p.drawText("Page 1/2", { x: 400, y: 16, size: 8 });
    const x = 100,
      y = 420,
      end = x + (mm * 72) / 25.4;
    p.drawLine({ start: { x, y }, end: { x: end, y }, thickness: 0.3 });
    for (const start of [x, end])
      p.drawLine({ start: { x: start - 3, y: y - 3 }, end: { x: start + 3, y: y + 3 }, thickness: 0.3 });
    p.drawText("5,00", { x: (x + end) / 2 - 12, y: y + 2, size: 8 });
    const bytes = await doc.save(),
      hash = createHash("sha256").update(bytes).digest("hex");
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({
      bytes,
      fileName: "plan.pdf",
      mimeType: "application/pdf",
    });
    expect(
      await inspectRevisionScale({
        projectId: crypto.randomUUID(),
        documentId: crypto.randomUUID(),
        page: 1,
        hash,
      }),
    ).toMatchObject({ ok: true, data: { denominator } });
  },
);
