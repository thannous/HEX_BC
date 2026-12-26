import { PDFDocument, PDFName } from "pdf-lib";
import { expect, it, vi } from "vitest";

import { createShownPageStrokesReader } from "@/components/plan-traces/readShownPageStrokes";

vi.mock("pdfjs-dist", () => import("pdfjs-dist/legacy/build/pdf.mjs"));

it.each([")", "/Missing Do", "/Missing sh", ""])("does not offer a partial pipe when a PDF stream is malformed (fault %s)", async (broken) => {
  const source = await PDFDocument.create();
  const sheet = source.addPage([200, 200]);
  const ink = "10 10 m 100 10 l S q Q q Q ".repeat(300) + broken + " " + "10 30 m 100 30 l S";
  sheet.node.set(PDFName.of("Contents"), source.context.register(source.context.stream(ink)));
  const pdfjs = await import("pdfjs-dist");
  const task = pdfjs.getDocument({ data: await source.save(), verbosity: 0 });
  try {
    const document = await task.promise;
    const page = await document.getPage(1);
    const read = createShownPageStrokesReader()(page, document);
    if (broken) await expect(read(new AbortController().signal)).rejects.toThrow();
    else await expect(read(new AbortController().signal)).resolves.toMatchObject({ status: "read", strokes: { count: 301 } });
  } finally {
    await task.destroy();
  }
});
