import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { PDFDocument, PDFHexString } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

// The PDF reader runs for real; one test gives what it would read of a page too dense to print in a fixture.
vi.mock("@/lib/pdf/page-render-server", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/pdf/page-render-server")>();
  return { ...original, renderPdfPages: vi.fn(original.renderPdfPages) };
});

import { AFFAIRE_INTAKE_BUCKET } from "@/lib/affaires/intake";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { buildDeducedTakeoffPreparation } from "@/lib/takeoff/preparation-from-dossier";
import { planReadingReferenceFiles } from "@/lib/takeoff/plan-reading-inputs";
import { printedPdf } from "@/lib/takeoff/plan-reading.test-fixtures";
import {
  createPreparationReferenceBudget, loadPlanReadingReferences, readPreparationReference,
} from "@/lib/takeoff/preparation-reference-loader";
import { toPreparationIntakeSource, type PreparationIntakeDocument } from "@/lib/takeoff/preparation-sources";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const DOCUMENT_ID = "55555555-5555-4555-8555-555555555555";
const UPLOAD_ID = "77777777-7777-4777-8777-777777777777";
const job = {
  id: "66666666-6666-4666-8666-666666666666", tenant_id: TENANT_ID,
  estimate_version_id: VERSION_ID,
} as TakeoffJobProcessingRow;

type Document = PreparationIntakeDocument & {
  tenant_id: string; project_id: string; upload_status: string;
  deleted_at: string | null; deletion_token: string | null;
};

function fixture(bytes: Buffer, overrides: Partial<Document> = {}) {
  const document: Document = {
    id: DOCUMENT_ID, tenant_id: TENANT_ID, project_id: PROJECT_ID,
    file_name: "CCTP plomberie.pdf", upload_id: UPLOAD_ID, storage_path: `${TENANT_ID}/${PROJECT_ID}/${UPLOAD_ID}/${DOCUMENT_ID}/cctp.pdf`,
    size_bytes: bytes.byteLength, mime_type: "application/pdf", document_kind: "cctp",
    updated_at: "2026-10-29T09:00:00.000Z", upload_status: "uploaded",
    deleted_at: null, deletion_token: null, ...overrides,
  };
  const source: TakeoffPreparationSource = {
    ...toPreparationIntakeSource(document), active: true, confirmed: true,
    revision: "B", content_hash: createHash("sha256").update(bytes).digest("hex"),
  };
  return { document, source };
}

function snapshot(sources: TakeoffPreparationSource[]) {
  const preparation = createEmptyTakeoffPreparation();
  preparation.objective = "extract_quantities";
  preparation.objective_confirmed = true;
  preparation.scope.inclusions = ["Quantités documentaires de plomberie"];
  preparation.scope.confirmed = true;
  preparation.sources = sources;
  preparation.conventions.unit = "u";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  return createTakeoffPreparationSnapshot({
    preparation, revision: 1, confirmedBy: TENANT_ID, confirmedAt: "2026-10-29T10:00:00.000Z",
  });
}

function database(documents: Document[], bytes: Buffer, options: {
  missingVersion?: boolean; missingFile?: boolean; onDownload?: () => void;
  downloadBytes?: Buffer; downloadSize?: number;
} = {}) {
  const download = vi.fn(async () => {
    options.onDownload?.();
    const blob = new Blob([Uint8Array.from(options.downloadBytes ?? bytes)]);
    if (options.downloadSize !== undefined) Object.defineProperty(blob, "size", { value: options.downloadSize });
    return { data: options.missingFile ? null : blob, error: null };
  });
  const storageFrom = vi.fn(() => ({ download }));
  const from = vi.fn((table: string) => {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const rows = () => (table === "estimate_versions"
      ? options.missingVersion ? [] : [{ id: VERSION_ID, tenant_id: TENANT_ID, project_id: PROJECT_ID }]
      : documents).filter((row) => filters.every((filter) => filter(row)));
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      is: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      order: () => builder,
      abortSignal: () => builder,
      range: async (start: number, end: number) => ({ data: rows().slice(start, end + 1), error: null, count: rows().length }),
      single: async () => ({ data: rows()[0] ?? null, error: null }),
    };
    return builder;
  });
  return { supabase: { from, storage: { from: storageFrom } } as unknown as AuthenticatedTenantContext["supabase"], download, storageFrom, from };
}

/** A fictional CCTP of three pages, each printing its own prescription; the second also a planned quantity and a price. */
const CCTP_PAGES = [
  "3.1 Alimentations\nTubes cuivre écroui Ø 16 x 1,5 brasés.",
  "Canalisations en PVC DN 40, pose en apparent.\nPrévoir 120 m de tube PVC.\nTube PVC DN 40 : 12,50 EUR le mètre.",
  "Calorifuge en coquilles, épaisseur 30 mm.",
];
const pdfBytes = () => printedPdf(CCTP_PAGES);
const attachedText = (reference: { file: { data: string } }) => Buffer.from(reference.file.data, "base64").toString("utf8");

/** A PDF without any text: what a scanner produces. */
async function scannedPdf() {
  const pdf = await PDFDocument.create();
  for (const width of [101, 202, 303]) pdf.addPage([width, 500]);
  return Buffer.from(await pdf.save());
}

describe("confirmed preparation reference contents", () => {
  it.each(["planning", "methodology", "reference_estimate"])("skips a %s annex without downloading any bytes", async documentUse => {
    const bytes = Buffer.from("Ancien dossier fictif");
    const { document, source } = fixture(bytes, { document_kind: "annexes", extracted_metadata: { documentUse } });
    const { supabase, download } = database([document], bytes);
    await expect(loadPlanReadingReferences({ supabase, job, snapshot: snapshot([source]) })).resolves.toEqual([]);
    expect(download).not.toHaveBeenCalled();
  });

  it("loads a deduced reference by its attested identity and bytes without human reservation acceptance", async () => {
    const bytes = Buffer.from("Notice fictive : accessoires de plomberie");
    const { document, source } = fixture(bytes, { file_name: "CCTP fictif.txt", mime_type: "text/plain" });
    const plan = { ...source, document_id: "plan", kind: "plan" as const, plan_set_id: "jeu-fictif", revision: null };
    const preparation = buildDeducedTakeoffPreparation({ sources: [plan, { ...source, confirmed: false }], planSetId: "jeu-fictif" });
    const selected = createTakeoffPreparationSnapshot({ preparation, revision: 1, confirmedBy: TENANT_ID, confirmedAt: "2026-11-20T10:00:00Z" });
    const { supabase, download } = database([document], bytes);
    const loaded = await loadPlanReadingReferences({ supabase, job, snapshot: selected });
    expect(loaded).toHaveLength(1);
    expect(download).toHaveBeenCalledWith(document.storage_path);
    expect(selected.readiness.reservations).toEqual([]);
  });
  // M653-02: a reading receives of a CCTP its passages of prescription, as text: never the PDF, a planned quantity or a price.
  it("attaches of a PDF the prescription its pages print, as text, without its planned quantities and prices", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    const db = database([document], bytes);
    const result = await loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) });
    expect(planReadingReferenceFiles(result)).toEqual([{ mimeType: "text/plain", data: Buffer.from([
      "Alimentations", "Tubes cuivre écroui Ø 16 x 1,5 brasés.", "Canalisations en PVC DN 40, pose en apparent.",
      "Calorifuge en coquilles, épaisseur 30 mm.",
    ].join("\n"), "utf8").toString("base64") }]);
    // What a prompt names of the piece attached: its identity, kind, name and indice.
    expect(result[0]).toMatchObject({ documentId: DOCUMENT_ID, kind: "cctp", name: document.file_name, revision: source.revision });
    expect(db.storageFrom).toHaveBeenCalledWith(AFFAIRE_INTAKE_BUCKET);
    expect(db.download).toHaveBeenCalledExactlyOnceWith(document.storage_path);
  });

  it("reads only the selected PDF pages, in their confirmed order", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    source.pages = [3, 1];
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(result[0])).toBe("Calorifuge en coquilles, épaisseur 30 mm.\nAlimentations\nTubes cuivre écroui Ø 16 x 1,5 brasés.");
  });

  // A scanned or protected CCTP, or one whose every passage is withheld: nothing is attached, and the analysis reads its
  // plans without it.
  it.each([
    ["without any text", scannedPdf],
    ["whose every passage carries a quantity or a price", () => printedPdf(["Prévoir 120 m de tube PVC.\nForfait de raccordement."])],
    ["protected by a password", async () => {
      const pdf = await PDFDocument.load(await pdfBytes());
      pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({ Filter: "Standard", V: 1, R: 2, P: -4,
        O: PDFHexString.of("00".repeat(32)), U: PDFHexString.of("00".repeat(32)) }));
      return Buffer.from(await pdf.save({ useObjectStreams: false }));
    }],
  ])("attaches nothing of a PDF %s, and does not fail the analysis", async (_label, make) => {
    const bytes = await make();
    const { document, source } = fixture(bytes);
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).resolves.toEqual([]);
  });

  // A line the PDF reader cut may end on the number its unit followed: it is never a passage.
  it("drops the last line of a PDF page read up to its text bound", async () => {
    // 40 printed lines of 1 483 characters on a page wide enough to print them whole: more than the bound of a page.
    const line = Array.from({ length: 28 }, () => "Canalisations en PVC, pose en apparent sur colliers.").join(" ");
    const bytes = await printedPdf([Array.from({ length: 40 }, () => line).join("\n")], { width: 3_000, fontSize: 2 });
    const { document, source } = fixture(bytes);
    const [reference] = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    const lines = attachedText(reference).split("\n");
    expect(new Set(lines)).toEqual(new Set([line]));
    expect(lines.length).toBeLessThan(40);
  });

  // The two ways the reader stops before the end of a page: it marks the text truncated (too many text items), or the
  // text reaches the bound exactly, between two items of a line, unmarked.
  it.each([
    ["marked truncated", (line: string, cut: string) => ({ text: `${line}\n${cut}`, textTruncated: true })],
    ["read up to the bound exactly", (line: string, cut: string) => ({
      text: `${`${line}\n`.repeat(Math.ceil(40_000 / (line.length + 1)))}`.slice(0, 40_000 - cut.length - 1) + `\n${cut}`, textTruncated: false })],
  ] as const)("drops the last line of a PDF page %s", async (_case, read) => {
    const line = "Calorifuge en coquilles.";
    const page = read(line, "Tube cuivre Ø 22 x 35");
    vi.mocked(renderPdfPages).mockResolvedValueOnce({ durationMs: 5, pages: [{ page: 1, ...page }] } as never);
    const bytes = await printedPdf(["Page dense."]);
    const { document, source } = fixture(bytes);
    const [reference] = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(reference)).not.toContain("35");
    expect(attachedText(reference).split("\n")[0]).toBe(line);
  });

  it("drops a PDF line too long to be read whole, which would end on a length read as a thickness", async () => {
    const kept = "Calorifuge en coquilles.";
    const opening = "Tube cuivre ";
    const cut = " Ø 22 x 35";
    const long = `${opening}${"a".repeat(2_000 - opening.length - cut.length)}${cut} m de longueur`;
    // A page wide enough to print the whole line.
    const bytes = await printedPdf([`${long}\n${kept}`], { width: 3_000, fontSize: 2 });
    const { document, source } = fixture(bytes);
    const [reference] = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(reference)).toBe(kept);
  });

  const readCctp = (bytes: Buffer, budget = createPreparationReferenceBudget()) => readPreparationReference({
    piece: { kind: "cctp", documentId: DOCUMENT_ID, name: "CCTP.pdf", revision: null }, bytes, format: "pdf",
    document: { file_name: "CCTP.pdf", mime_type: "application/pdf" }, pages: [] }, budget);
  const pageRead = (page: number, text = "Canalisations en PVC, pose en apparent.") => ({ page, text, textTruncated: false, failed: false });

  // What the reader did not read whole is in no passage: the piece is attached less those pages, which are counted.
  it("reads every page of a PDF whole, a page without text included", async () => {
    const pdf = await PDFDocument.load(await pdfBytes());
    pdf.addPage([300, 300]);
    await expect(readCctp(Buffer.from(await pdf.save()))).resolves.toMatchObject({ unreadPages: 0, withheld: 2 });
  });

  it.each([
    ["not read before the delay", [pageRead(1), pageRead(3)]],
    ["that could not be read", [pageRead(1), { ...pageRead(2, ""), failed: true }, pageRead(3)]],
    ["cut at its text bound", [pageRead(1), { ...pageRead(2), textTruncated: true }, pageRead(3)]],
    ["one line of which is too long to be read whole", [pageRead(1), pageRead(2, `Pose en apparent.\n${"a".repeat(2_000)}`), pageRead(3)]],
  ])("counts a page of a PDF %s, and attaches the text of the others", async (_case, pages) => {
    vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "partial", timedOut: true, durationMs: 20_000, pages } as never);
    const admission = await readCctp(await pdfBytes());
    expect(admission.unreadPages).toBe(1);
    expect(attachedText(admission.reference!).split("\n").filter((line) => line.startsWith("Canalisations"))).toHaveLength(2);
  });

  // The unit of a number that ends a line may be in what the reader did not read whole after it: « Tube cuivre Ø 22 x 35 »
  // before « m en vide sanit… ». Whatever the reason the text is missing, that line is not transmitted.
  const ENDS_ON_A_NUMBER = "Tube cuivre Ø 22 x 35";
  const filledToTheBound = (ending: string) => `${"Pose en apparent.\n".repeat(2_500).slice(0, 40_000 - ending.length - 1)}\n${ending}`;
  it.each([
    ["the last line of its page, cut where the reader marks the text truncated",
      [{ ...pageRead(1, `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}\nm en vide sanit`), textTruncated: true }, pageRead(2), pageRead(3)]],
    ["the last line of its page, cut at the text bound exactly",
      [pageRead(1, filledToTheBound(`${ENDS_ON_A_NUMBER}\nm en vide sanit`)), pageRead(2), pageRead(3)]],
    ["a line too long to be read whole",
      [pageRead(1, `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}\n${"m en vide sanitaire ".repeat(100)}\nPose sur colliers.`), pageRead(2), pageRead(3)]],
    ["a page that could not be read", [pageRead(1, `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`), { ...pageRead(2, ""), failed: true }, pageRead(3)]],
    ["a page not read before the delay", [pageRead(1, `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`), pageRead(3)]],
  ])("withholds a PDF line that ends on a number before %s", async (_case, pages) => {
    vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "partial", timedOut: true, durationMs: 5, pages } as never);
    const admission = await readCctp(await pdfBytes());
    const lines = attachedText(admission.reference!).split("\n");
    expect(lines).not.toContain(ENDS_ON_A_NUMBER);
    expect(lines.join("\n")).not.toMatch(/35|sanit/);
    // The lines read whole around it are transmitted.
    expect(lines.some((line) => line === "Calorifuge en coquilles." || line === "Pose en apparent.")).toBe(true);
    expect(admission).toMatchObject({ withheld: 1, unreadPages: 1 });
  });

  it("transmits the PDF line that ends its page on a number when the next page is read whole", async () => {
    vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "complete", timedOut: false, durationMs: 5,
      pages: [pageRead(1, ENDS_ON_A_NUMBER), pageRead(2), pageRead(3)] } as never);
    await expect(readCctp(await pdfBytes())).resolves.toMatchObject({ withheld: 0, unreadPages: 0 });
  });

  // TI-780: a page break cuts a line as a line break does, whether or not the member retained the page beyond it. That
  // page is read for the rule alone: nothing of it is attached, withheld, counted unread or charged to the retained pages.
  const readPages = (bytes: Buffer, pages: number[], budget = createPreparationReferenceBudget()) => readPreparationReference({
    piece: { kind: "cctp", documentId: DOCUMENT_ID, name: "CCTP.pdf", revision: null }, bytes, format: "pdf",
    document: { file_name: "CCTP.pdf", mime_type: "application/pdf" }, pages }, budget);
  describe("the page beyond a retained page", () => {
    it("withholds the last line of the only retained page, which ends on a number, when the next page opens with its unit", async () => {
      const bytes = await printedPdf([`Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`, "m en vide sanitaire.\nPose sur colliers isophoniques."]);
      const budget = createPreparationReferenceBudget();
      const admission = await readPages(bytes, [1], budget);
      expect(attachedText(admission.reference!)).toBe("Calorifuge en coquilles.");
      expect(admission).toMatchObject({ withheld: 1, unreadPages: 0 });
      expect(budget.retainedPages).toBe(1);
    });

    it("transmits that line when the next page opens with something else", async () => {
      const bytes = await printedPdf([`Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`, "Pose en apparent.\nPose sur colliers isophoniques."]);
      const admission = await readPages(bytes, [1]);
      expect(attachedText(admission.reference!)).toBe(`Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`);
      expect(admission).toMatchObject({ withheld: 0, unreadPages: 0 });
    });

    // Pages 1 and 3 retained: page 1 meets page 2 in the document, not page 3.
    it.each([
      ["withholds", "m en vide sanitaire.", "Pose en apparent.", 1],
      ["transmits", "Pose en apparent.", "m en vide sanitaire.", 0],
    ] as const)("%s the last line of page 1 of pages 1 and 3 by the opening of page 2", async (_case, second, third, withheld) => {
      const bytes = await printedPdf([`Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`, second, third]);
      const admission = await readPages(bytes, [1, 3]);
      expect(admission).toMatchObject({ withheld, unreadPages: 0 });
      expect(attachedText(admission.reference!).split("\n").includes(ENDS_ON_A_NUMBER)).toBe(withheld === 0);
      expect(attachedText(admission.reference!)).not.toContain(second);
    });

    // The selection's order is not the document's: page 1 retained after page 2 still meets page 2.
    it("reads the page that follows a retained page by its number, whatever the selection's order", async () => {
      const bytes = await printedPdf([`Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`, "m en vide sanitaire.", "Pose en apparent."]);
      const admission = await readPages(bytes, [2, 1]);
      expect(attachedText(admission.reference!)).toBe("m en vide sanitaire.\nCalorifuge en coquilles.");
      expect(admission).toMatchObject({ withheld: 1, unreadPages: 0 });
    });

    it("withholds the percentage that opens a retained page when the page before it ends on an allowance", async () => {
      const bytes = await printedPdf(["Calorifuge en coquilles.\nPrévoir une surlongueur de", "10 % pour les coupes.\nPose sur colliers."]);
      const admission = await readPages(bytes, [2]);
      expect(attachedText(admission.reference!)).toBe("Pose sur colliers.");
      expect(admission).toMatchObject({ withheld: 1, unreadPages: 0 });
    });

    // What the page before holds is unknown: its last line may be the allowance's word. It is no retained page to count.
    it.each([
      ["could not be read", [{ ...pageRead(1, ""), failed: true }]],
      ["was not read before the delay", []],
      ["was cut on its last line", [{ ...pageRead(1, "Calorifuge en coquilles.\nPrévoir une surlong"), textTruncated: true }]],
    ])("withholds the percentage that opens a retained page when the page before it %s", async (_case, before) => {
      vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "partial", timedOut: true, durationMs: 5,
        pages: [pageRead(2, "10 % pour les coupes.\nPose sur colliers."), ...before] } as never);
      const admission = await readPages(await pdfBytes(), [2]);
      expect(attachedText(admission.reference!)).toBe("Pose sur colliers.");
      expect(admission).toMatchObject({ withheld: 1, unreadPages: 0 });
    });

    // What the next page holds is unknown: its first line may be the unit. It is no retained page to count.
    it.each([
      ["could not be read", [{ ...pageRead(2, ""), failed: true }]],
      ["was not read before the delay", []],
      ["has no line with content", [pageRead(2, " \n \n")]],
      ["was cut on its only line", [{ ...pageRead(2, "m en vide sanit"), textTruncated: true }]],
    ])("withholds the last line of a retained page, which ends on a number, when the next page %s", async (_case, beyond) => {
      vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "partial", timedOut: true, durationMs: 5,
        pages: [pageRead(1, `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`), ...beyond] } as never);
      const admission = await readPages(await pdfBytes(), [1]);
      expect(attachedText(admission.reference!)).toBe("Calorifuge en coquilles.");
      expect(admission).toMatchObject({ withheld: 1, unreadPages: 0 });
    });

    it("transmits the last line of the last page of the document, which nothing follows", async () => {
      const bytes = await printedPdf(["m en vide sanitaire.", `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`]);
      const admission = await readPages(bytes, [2, 1]);
      expect(attachedText(admission.reference!).split("\n")).toContain(ENDS_ON_A_NUMBER);
      expect(admission).toMatchObject({ withheld: 0, unreadPages: 0 });
    });
  });

  // TI-785: PDF.js reads a page's running footer, then the next page's running header, between the last line of a page
  // and the first of the next. A quantity the page break cut is read past them, never by them alone.
  describe("running headers and footers", () => {
    const HEADER = "Lot 12 - Plomberie";
    const numbered = (page: number, pages: number) => `Page ${page}/${pages}`;
    const withMargins = (pages: string[], margins: Parameters<typeof printedPdf>[2] = { header: HEADER, footer: numbered }) =>
      printedPdf(pages, undefined, margins);
    const FIRST = `Calorifuge en coquilles.\n${ENDS_ON_A_NUMBER}`;
    const THIRD = "Robinetterie en laiton.";
    const RETAINED = [["pages 1 and 2 retained", [1, 2]], ["page 1 retained, page 2 beside it", [1]]] as const;

    it("are read by PDF.js between the last line of a page and the first of the next", async () => {
      const read = await renderPdfPages(await withMargins([FIRST, "m en vide sanitaire.", THIRD]), { pages: [1, 2],
        maxTextCharsPerPage: 40_000, textItemOverflow: "truncate", limits: { timeoutMs: 10_000 } });
      expect(read.pages.map((page) => page.text.split("\n").map((line) => line.trim()))).toEqual([
        [HEADER, "Calorifuge en coquilles.", ENDS_ON_A_NUMBER, "Page 1/3"], [HEADER, "m en vide sanitaire.", "Page 2/3"]]);
    });

    it.each(RETAINED)("withhold the last line of page 1, which ends on a number, when page 2 opens with its unit (%s)", async (_case, pages) => {
      const bytes = await withMargins([FIRST, "m en vide sanitaire.\nPose sur colliers isophoniques.", THIRD]);
      const budget = createPreparationReferenceBudget();
      const admission = await readPages(bytes, [...pages], budget);
      // A running line is a passage: the header is transmitted, the footer withheld (its « /3 » is no characteristic).
      expect(attachedText(admission.reference!)).toBe(pages.length === 2
        ? `${HEADER}\nCalorifuge en coquilles.\n${HEADER}\nm en vide sanitaire.\nPose sur colliers isophoniques.`
        : `${HEADER}\nCalorifuge en coquilles.`);
      expect(admission).toMatchObject({ withheld: pages.length + 1, unreadPages: 0 });
      expect(budget.retainedPages).toBe(pages.length);
    });

    it.each(RETAINED)("transmit that line when page 2 opens with something else (%s)", async (_case, pages) => {
      const bytes = await withMargins([FIRST, "Pose en apparent.\nPose sur colliers isophoniques.", THIRD]);
      const admission = await readPages(bytes, [...pages]);
      expect(attachedText(admission.reference!).split("\n")).toContain(ENDS_ON_A_NUMBER);
      expect(admission).toMatchObject({ withheld: pages.length, unreadPages: 0 });
    });

    it.each([["pages 1 and 2 retained", [1, 2]], ["page 2 retained, page 1 beside it", [2]]] as const)(
      "withhold the percentage that opens page 2 when page 1 ends on an allowance (%s)", async (_case, pages) => {
        const bytes = await withMargins(["Calorifuge en coquilles.\nPrévoir une surlongueur de", "10 % pour les coupes.\nPose sur colliers.", THIRD]);
        const lines = attachedText((await readPages(bytes, [...pages])).reference!).split("\n");
        expect(lines).toContain("Pose sur colliers.");
        expect(lines.join("\n")).not.toMatch(/surlongueur|10 %/);
      });

    // Folded digits: « Page 4/20 » and « Page 5/20 » are one footer, past which page 1 meets page 2.
    it("take a numbered footer for one footer whatever its page number", async () => {
      const bytes = await withMargins([FIRST, "m en vide sanitaire.\nPose sur colliers.", THIRD],
        { footer: (page) => `Page ${page + 3}/20` });
      const admission = await readPages(bytes, [1]);
      expect(attachedText(admission.reference!)).toBe("Calorifuge en coquilles.");
    });

    // A line that repeats where a header stands but is none: reading past it never transmits what reading beside it
    // withholds. Every page opens with the unit of the line before it.
    it.each([["every page retained", [1, 2, 3]], ["page 1 retained, page 2 beside it", [1]]] as const)(
      "withhold a line that ends on a number before a line taken for a header (%s)", async (_case, pages) => {
        const opening = "m en vide sanitaire.";
        const bytes = await printedPdf([`${opening}\n${FIRST}`, `${opening}\nPose sur colliers.\nTube acier Ø 28 x 12`, `${opening}\nPose en apparent.`]);
        const lines = attachedText((await readPages(bytes, [...pages])).reference!).split("\n");
        expect(lines).toContain("Calorifuge en coquilles.");
        expect(lines.join("\n")).not.toMatch(/22 x 35|28 x 12/);
      });

    // A neighbour's running lines stand in the document's order: its body, then its footer, then the retained page. The
    // footer « Évacuations - Chutes » ends on an allowance's word: the percentage that opens the retained page after it
    // is withheld, as the line right before it says.
    it("read the running lines of the page before a retained page in the document's order", async () => {
      const bytes = await withMargins(["Calorifuge en coquilles.\nPose sur colliers.", "Pente de 2 % minimum.\nPose en apparent.", THIRD],
        { footer: () => "Évacuations - Chutes" });
      const lines = attachedText((await readPages(bytes, [2])).reference!).split("\n");
      expect(lines).toContain("Pose en apparent.");
      expect(lines.join("\n")).not.toContain("2 %");
    });

    // Ranks are counted on the lines with content: an empty line between the header and the body moves no rank.
    it("count the ranks of running lines on the lines with content, past an empty line", async () => {
      vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "complete", durationMs: 5, pages: [
        pageRead(1, `${HEADER}\n\nCalorifuge en coquilles.\n${ENDS_ON_A_NUMBER}\n${numbered(1, 3)}`),
        pageRead(2, `${HEADER}\n\nm en vide sanitaire.\n${numbered(2, 3)}`),
        pageRead(3, `${HEADER}\n\n${THIRD}\n${numbered(3, 3)}`),
      ] } as never);
      const lines = attachedText((await readPages(await pdfBytes(), [1, 2])).reference!).split("\n");
      expect(lines).toContain("Calorifuge en coquilles.");
      expect(lines).not.toContain(ENDS_ON_A_NUMBER);
    });

    // A line not read whole repeats nothing, and leaves the footer of its page to be found against the page beside it.
    it("find the footer of a retained page that holds a line not read whole", async () => {
      vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "complete", durationMs: 5, pages: [
        pageRead(1, `${HEADER}\n${"Texte trop long. ".repeat(150)}\n${ENDS_ON_A_NUMBER}\n${numbered(1, 3)}`),
        pageRead(2, `${HEADER}\nm en vide sanitaire.\n${numbered(2, 3)}`),
      ] } as never);
      const admission = await readPages(await pdfBytes(), [1]);
      expect(attachedText(admission.reference!).split("\n")).not.toContain(ENDS_ON_A_NUMBER);
      expect(admission.unreadPages).toBe(1);
    });

    // The page beside a retained page gives no evidence (not read, or without text): a footer may hide its unknown
    // opening. The retained page's edge that faces it is read past, so a line that ends on a number before it is withheld.
    it.each([
      ["were not read before the delay", []],
      ["have no text", [pageRead(1, " \n"), pageRead(3, "")]],
    ])("withhold a line that ends on a number above a footer when the pages beside it %s", async (_case, beside) => {
      vi.mocked(renderPdfPages).mockResolvedValueOnce({ status: "partial", timedOut: true, durationMs: 5, pages: [
        pageRead(2, `${HEADER}\nCalorifuge en coquilles.\n${ENDS_ON_A_NUMBER}\n${numbered(2, 3)}`), ...beside,
      ] } as never);
      const admission = await readPages(await pdfBytes(), [2]);
      const lines = attachedText(admission.reference!).split("\n");
      expect(lines).toContain("Calorifuge en coquilles.");
      expect(lines).not.toContain(ENDS_ON_A_NUMBER);
      expect(admission.unreadPages).toBe(0);
    });

    // The line right after the last line of a page, here a running header that opens with a unit (« Unités
    // terminales »), withholds it as before: past the header, the page opens with something else.
    it.each(RETAINED)("withhold a line that ends on a number before a running header that opens with a unit (%s)", async (_case, pages) => {
      const bytes = await withMargins([FIRST, "Pose en apparent.", THIRD], { header: "Unités terminales - Lot 12" });
      const lines = attachedText((await readPages(bytes, [...pages])).reference!).split("\n");
      expect(lines).toContain("Calorifuge en coquilles.");
      expect(lines).not.toContain(ENDS_ON_A_NUMBER);
    });
  });

  // A line break between an allowance and its percentage, as a PDF and a plain text both print it: neither line is
  // transmitted, since « 10 % » alone would read as a characteristic.
  it.each([
    ["a PDF", "pdf", async (text: string) => printedPdf([text])],
    ["a plain text", "text", async (text: string) => Buffer.from(text.replace(/\n/g, "\r\n"), "utf8")],
  ] as const)("withholds the percentage of an allowance that %s cuts from it at a line break", async (_case, format, make) => {
    const bytes = await make("Calorifuge en coquilles.\nPrévoir une surlongueur de\n10 % pour les coupes.\nPose sur colliers.");
    const name = format === "pdf" ? "CCTP.pdf" : "CCTP.txt";
    const admission = await readPreparationReference({ piece: { kind: "cctp", documentId: DOCUMENT_ID, name, revision: null }, bytes, format,
      document: { file_name: name, mime_type: format === "pdf" ? "application/pdf" : "text/plain" }, pages: [] }, createPreparationReferenceBudget());
    expect(attachedText(admission.reference!)).toBe("Calorifuge en coquilles.\nPose sur colliers.");
    expect(admission.withheld).toBe(2);
  });

  // The sealing runs in a member's request: the references of one analysis share the time PDF.js may take.
  it("gives each PDF at most its own delay of what is left of the references' reading time, then reads no more", async () => {
    const reader = vi.mocked(renderPdfPages);
    reader.mockClear();
    const budget = createPreparationReferenceBudget();
    const bytes = await pdfBytes();
    const spent = (durationMs: number) => reader.mockResolvedValueOnce({ status: "complete", durationMs, pages: [pageRead(1), pageRead(2), pageRead(3)] } as never);
    const delays: number[] = [];
    for (const durationMs of [20_000, 20_000, 15_000, 5_000]) {
      spent(durationMs);
      await expect(readCctp(bytes, budget)).resolves.toMatchObject({ unreadPages: 0 });
      delays.push(reader.mock.lastCall![1].limits!.timeoutMs!);
    }
    expect(delays).toEqual([20_000, 20_000, 20_000, 5_000]);
    // The time is spent: the next piece is one without readable text, its pages unread, and PDF.js is not started.
    await expect(readCctp(bytes, budget)).resolves.toEqual({ reference: null, without: "text", withheld: 0, unreadPages: 3 });
    expect(reader).toHaveBeenCalledTimes(4);
  });

  // The CSV reading of a piece a reading receives (a CCTP's nomenclature). The same file classified as a DPGF is not
  // read at all: neither looked up nor downloaded (M653-02).
  it("converts a semicolon CSV of a CCTP row by row, keeping quoted labels and accents, and reads nothing of the same file as a DPGF", async () => {
    const csv = '\uFEFFRéférence;Matériau;Pose\n"Tube, Ø32";cuivre écroui;brasé\nTube PVC;2031;ml\nRobinet;laiton;vissé';
    const bytes = Buffer.from(csv, "utf8");
    const { document, source } = fixture(bytes, { file_name: "Nomenclature CCTP.csv", mime_type: "text/csv" });
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(result[0].file.mimeType).toBe("text/plain");
    // The row that carries a quantity is withheld whole.
    expect(attachedText(result[0]).split("\n")).toEqual([
      "Référence;Matériau;Pose", "Tube, Ø32;cuivre écroui;brasé", "Robinet;laiton;vissé"]);

    const dpgf = fixture(bytes, { file_name: "DPGF.csv", mime_type: "text/csv", document_kind: "dpgf" });
    const db = database([dpgf.document], bytes);
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([dpgf.source]) })).resolves.toEqual([]);
    expect(db.from).not.toHaveBeenCalled();
    expect(db.download).not.toHaveBeenCalled();
  });

  // A preparation confirmed before the reading rule may retain a DPGF and annexes, as many and as large as it liked,
  // some gone from the dossier since: none is looked up, counted in the bounds of the references, or able to fail the analysis.
  it("loads the CCTP of a preparation that retains 21 other written pieces, without looking any of them up", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    const others = Array.from({ length: 21 }, (_, index) => fixture(Buffer.from("x"), {
      id: `autre-${index}`, file_name: `Annexe ${index}.docx`, mime_type: null, document_kind: index ? "other" : "dpgf",
      size_bytes: 30 * 1024 * 1024 }).source);
    const db = database([document], bytes);
    const result = await loadPlanReadingReferences({ ...db, job, snapshot: snapshot([...others, source]) });
    expect(result.map((reference) => reference.documentId)).toEqual([DOCUMENT_ID]);
    expect(db.download).toHaveBeenCalledExactlyOnceWith(document.storage_path);
  });

  it.each(["xls", "xlsx"] as const)("reads every %s sheet row by row, beyond an intake snippet, and withholds the rows with a quantity", async (bookType) => {
    const letters = Array.from({ length: 25 }, (_, index) => String.fromCharCode(65 + index));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["Désignation", "Matériau"], ...letters.map((letter) => [`Réseau ${letter}`, "cuivre"]), ["Tube cuivre", 2031],
    ]), "Plomberie");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Vannes", "laiton"], ["Vannes", 37.5]]), "Chauffage");
    const bytes = Buffer.from(XLSX.write(workbook, { type: "buffer", bookType, compression: true }));
    const { document, source } = fixture(bytes, { file_name: `Nomenclature CCTP.${bookType}`, mime_type: null });
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(result[0]).split("\n")).toEqual([
      'Feuille "Plomberie"', "Désignation;Matériau", ...letters.map((letter) => `Réseau ${letter};cuivre`),
      'Feuille "Chauffage"', "Vannes;laiton"]);
  });

  it("decodes BOM-labelled UTF-16 text in full", async () => {
    const text = "Déductions : aucune.\nRobinets posés à 1,20 m du sol fini.";
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    const { document, source } = fixture(bytes, { file_name: "conventions.txt", mime_type: "text/plain" });
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(result[0])).toBe(text);
  });

  // A row is one passage, whatever its cells hold: a quantity on the second line of a cell withholds the whole row.
  it("withholds whole the row of a table whose cell carries a quantity on a line of its own", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["Vannes d'isolement", "laiton"], ["Tube PVC\nprévoir 120 m", "collé"], ["Robinets", "quart de tour"],
    ]), "Nomenclature");
    const bytes = Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    const { document, source } = fixture(bytes, { file_name: "Nomenclature CCTP.xlsx", mime_type: null });
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(result[0]).split("\n")).toEqual(['Feuille "Nomenclature"', "Vannes d'isolement;laiton", "Robinets;quart de tour"]);
  });

  it("reads a workbook whose formula has no stored result", async () => {
    const workbook = XLSX.utils.book_new();
    const sheet: XLSX.WorkSheet = { A1: { t: "n", f: 'B1&";"&C1' }, B1: { t: "s", v: "Tubes en cuivre" }, A2: { t: "s", v: "Vannes" }, "!ref": "A1:B2" };
    XLSX.utils.book_append_sheet(workbook, sheet, "Nomenclature");
    const bytes = Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
    const { document, source } = fixture(bytes, { file_name: "Nomenclature CCTP.xlsx", mime_type: null });
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(result[0])).toBe('Feuille "Nomenclature"\nVannes;');
  });

  it.each(["tenant_id", "project_id", "updated_at", "storage_path", "document_kind", "deleted_at", "deletion_token", "upload_status"])("rejects a changed %s without loading a substitute", async (field) => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    Object.assign(document, { [field]: "changed" });
    const db = database([document], bytes);
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT, retryable: false });
    expect(db.download).not.toHaveBeenCalled();
  });

  // The worker reads with the server's own client: a row of this affaire pointing to another affaire's object is
  // refused before any download, never attached.
  it("refuses, before any download, a reference whose Storage key is not this piece's in this affaire", async () => {
    const bytes = Buffer.from("CCTP d'une autre affaire");
    const foreign = `${TENANT_ID}/99999999-9999-4999-8999-999999999999/${UPLOAD_ID}/${DOCUMENT_ID}/cctp.txt`;
    const { document, source } = fixture(bytes, { file_name: "CCTP.txt", mime_type: "text/plain", storage_path: foreign });
    const db = database([document], bytes);
    await expect(loadPlanReadingReferences({ supabase: db.supabase as never, job, snapshot: snapshot([source]) }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("« CCTP.txt »") });
    expect(db.download).not.toHaveBeenCalled();
  });

  it("does not replace a missing confirmed ID with a document of the same name", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    document.id = "77777777-7777-4777-8777-777777777777";
    const db = database([document], bytes);
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT });
    expect(db.download).not.toHaveBeenCalled();
  });

  it("requires access to the job's estimate version before loading references", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    const db = database([document], bytes, { missingVersion: true });
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT });
    expect(db.download).not.toHaveBeenCalled();
  });

  it("requires a confirmed content digest before downloading", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    source.content_hash = null;
    const db = database([document], bytes);
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT });
    expect(db.download).not.toHaveBeenCalled();
  });

  it.each(["missing", "truncated", "same-size-changed"])("rejects %s confirmed bytes", async (failure) => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] ^= 1;
    const db = database([document], bytes, {
      missingFile: failure === "missing", downloadBytes: failure === "same-size-changed" ? changed : bytes,
      downloadSize: failure === "truncated" ? bytes.length - 1 : undefined,
    });
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT, retryable: false });
  });

  it("rejects metadata revised while the confirmed file is downloading", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    const db = database([document], bytes, { onDownload: () => { document.updated_at = "2026-10-29T12:00:00Z"; } });
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT });
  });

  it.each([
    { file_name: "CCTP.docx", mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID },
    { file_name: "CCTP.pdf", mime_type: "application/pdf", code: TakeoffErrorCode.TAKEOFF_PDF_CORRUPTED },
    { file_name: "Nomenclature CCTP.xlsx", mime_type: null, code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID },
    { file_name: "Nomenclature CCTP.xls", mime_type: null, code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID },
  ])("fails explicitly for unsupported or invalid $file_name contents", async ({ code, ...overrides }) => {
    const bytes = Buffer.from("not a valid document");
    const { document, source } = fixture(bytes, overrides);
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code, retryable: false });
  });

  it("names the row of a CSV whose quote is never closed", async () => {
    const bytes = Buffer.from('Matiere;Pose\n"laiton;visser\ncuivre;braser');
    const { document, source } = fixture(bytes, { file_name: "Nomenclature CCTP.csv", mime_type: "text/csv" });
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).rejects.toMatchObject({
      code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID, retryable: false,
      message: "La pièce confirmée « Nomenclature CCTP.csv » contient un guillemet non refermé (à partir de la ligne 2)." });
  });

  it("reads a text saved in Windows-1252 whose type names no charset", async () => {
    const text = "Calorifuge des réseaux encastrés.";
    const bytes = Buffer.from(text, "latin1");
    const { document, source } = fixture(bytes, { file_name: "CCTP.txt", mime_type: "text/plain" });
    const result = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(result[0])).toBe(text);
  });

  it("rejects an original PDF page that is outside the confirmed file", async () => {
    const bytes = await pdfBytes();
    const { document, source } = fixture(bytes);
    source.pages = [4];
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.CONFLICT });
  });

  it("rejects over-budget metadata before downloading an oversized reference", async () => {
    const bytes = Buffer.from("text");
    const { document, source } = fixture(bytes, { size_bytes: 20 * 1024 * 1024 + 1 });
    const db = database([document], bytes);
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE });
    expect(db.download).not.toHaveBeenCalled();
  });

  it("bounds the number of active references before any database or file reads", async () => {
    const bytes = Buffer.from("text");
    const sources = Array.from({ length: 21 }, (_, index) => fixture(bytes, {
      id: `reference-${index}`, file_name: `reference-${index}.txt`, mime_type: "text/plain",
    }).source);
    const db = database([], bytes);
    await expect(loadPlanReadingReferences({ ...db, job, snapshot: snapshot(sources) })).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE });
    expect(db.from).not.toHaveBeenCalled();
  });

  // What is attached is text, which every reader's adapter sends up to a bound: a piece whose transmitted text passes it
  // is refused, as the sealing refuses it, never sent to fail at the adapter.
  it("bounds the text attached of one reference, counted after decoding and after the rule", async () => {
    const line = "Canalisations en PVC, pose en apparent sur colliers.\n";
    const lines = Math.ceil(1.5 * 1024 * 1024 / line.length) + 1;
    const bytes = Buffer.from(line.repeat(lines), "latin1");
    const { document, source } = fixture(bytes, { file_name: "CCTP.txt", mime_type: "text/plain; charset=windows-1252" });
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE });
    // The same piece, its passages withheld but the first: what counts is what is attached.
    const withheld = Buffer.from(line + "Prévoir 120 m de tube.\n".repeat(lines), "latin1");
    const kept = fixture(withheld, { file_name: "CCTP.txt", mime_type: "text/plain; charset=windows-1252" });
    const result = await loadPlanReadingReferences({ ...database([kept.document], withheld), job, snapshot: snapshot([kept.source]) });
    expect(attachedText(result[0])).toBe(line.trim());
  });

  it("reads a retained page of a large PDF while rejecting its entire over-budget scope", async () => {
    const bytes = await printedPdf(Array.from({ length: 201 }, (_, index) => index === 200 ? "Calorifuge en coquilles." : "Sans objet."));
    const { document, source } = fixture(bytes);
    source.pages = [201];
    const selected = await loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) });
    expect(attachedText(selected[0])).toBe("Calorifuge en coquilles.");
    source.pages = [];
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE });
  });

  it("bounds actual XLSX inflation even when the central directory understates it", async () => {
    const compressed = deflateRawSync(Buffer.alloc(32 * 1024 * 1024 + 1));
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(8, 8);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(8, 10);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(1, 24);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(header.length + compressed.length, 16);
    const bytes = Buffer.concat([header, compressed, directory, end]);
    const { document, source } = fixture(bytes, { file_name: "Nomenclature CCTP.xlsx", mime_type: null });
    await expect(loadPlanReadingReferences({ ...database([document], bytes), job, snapshot: snapshot([source]) })).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID, retryable: false });
  });
});
