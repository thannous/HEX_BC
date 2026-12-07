import { createHash } from "node:crypto";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import * as XLSX from "xlsx";

import type { StructuredCallFile } from "@/lib/ai/structured-call";
import { servedRows, type FakeQuery, type FakeStorageCall } from "@/lib/takeoff/metre-m3.test-utils";
import {
  createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot, type TakeoffObjective, type TakeoffPreparation,
  type TakeoffPreparationSource,
} from "@/lib/takeoff/preparation";
import { toPreparationIntakeSource, toPreparationPlanSource } from "@/lib/takeoff/preparation-sources";

/**
 * A fictional dossier for the tests of what a reading of plans receives (M653-02): a plan, a CCTP, and the pieces no
 * reading receives (a DPGF as CSV, workbook or PDF, an unclassified annex), each carrying figures found nowhere else.
 * A test reads the request a reader was sent (`readerRequestText`) and looks for them.
 */

/**
 * A PDF whose pages print these texts, one printed line per line of text, each page's text readable in the PDF's own
 * content and by a PDF reader (a standard font, Latin-1 characters). A PDF reader reads of a line what the page's width
 * holds of it. `margins`: a running header printed at the top of every page and a footer at its bottom (given the
 * page's number and the number of pages), drawn before and after the body: PDF.js reads them in that order, so a
 * page's footer and the next page's header stand between its last line and the first of the next.
 */
export async function printedPdf(pages: readonly string[], layout: { width: number; fontSize: number } = { width: 595, fontSize: 12 },
  margins: { header?: string; footer?: (page: number, pages: number) => string } = {}) {
  const pdf = await PDFDocument.create();
  const font = pdf.context.register(pdf.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const printed = (line: string) => `(${line.replace(/[\\()]/g, "\\$&")}) Tj`;
  for (const [index, text] of pages.entries()) {
    const page = pdf.addPage([layout.width, 842]);
    const lines = text.split("\n").map((line) => `${printed(line)} T*`).join(" ");
    const header = margins.header === undefined ? "" : `BT /F1 9 Tf 40 815 Td ${printed(margins.header)} ET `;
    const footer = margins.footer ? ` BT /F1 9 Tf 270 30 Td ${printed(margins.footer(index + 1, pages.length))} ET` : "";
    page.node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.stream(
      `${header}BT /F1 ${layout.fontSize} Tf 16 TL 40 780 Td ${lines} ET${footer}`)));
    page.node.set(PDFName.of("Resources"), pdf.context.obj({ Font: { F1: font } }));
  }
  return Buffer.from(await pdf.save());
}

/** What each page of a PDF prints, in order. */
export async function pdfPagesText(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((entry) => pdf.context.lookup(entry)) : [contents];
    return streams.flatMap((stream) => stream instanceof PDFRawStream
      ? [Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")] : []).join("\n");
  });
}

/** An attached file as its reader reads it: the text a PDF prints, or the text itself. */
export async function attachedText(file: StructuredCallFile) {
  const bytes = Buffer.from(file.data, "base64");
  return file.mimeType === "application/pdf" ? (await pdfPagesText(bytes)).join("\n") : bytes.toString("utf8");
}

/** Everything one call hands its reader: its prompt, then each attached file as it reads it. */
export async function readerRequestText(call: { prompt: string; files?: readonly StructuredCallFile[] }) {
  return [call.prompt, ...await Promise.all((call.files ?? []).map(attachedText))].join("\n␞\n");
}

/** The figures of the pieces no reading receives. None is printed on the plan, in the CCTP or typed by a member. */
export type DocumentaryFigures = { quantity: string; decimal: string; price: string };
export const DPGF_FIGURES: DocumentaryFigures = { quantity: "2031", decimal: "7,77", price: "318,50" };
/** The number in the DPGF's file name, the annex's own figure and the number in its name. */
export const DPGF_NAME_FIGURE = "4242";
export const ANNEX_FIGURE = "6060";
export const ANNEX_NAME_FIGURE = "5150";
/** The figure of a reservation raised from the DPGF. */
export const DPGF_RESERVATION_FIGURE = "8118";
/** What only the CCTP says, and what the plan alone prints. */
export const CCTP_PRESCRIPTION = "pose en apparent sur colliers";
export const PLAN_PRINT = "PVC DN 40";
/**
 * The planned quantity and the price the CCTP also carries, each in a passage of its own, the number of ouvrages it
 * writes as the factor of a characteristic (`count`: « N x 30 m3/h »), the length it writes after a diameter on a line
 * cut before its unit (`cut`: « Ø 22 x N », then « m »), and the figure of a reservation raised from the CCTP. A
 * reading receives the CCTP's prescription and none of them.
 */
export type CctpFigures = { quantity: string; price: string; count: string; cut: string };
export const CCTP_FIGURES: CctpFigures = { quantity: "3170", price: "46,90", count: "7413", cut: "9257" };
/** A file name of the CCTP that carries a number of dwellings: a reading is told the reference's rank instead. */
export const CCTP_NAME_FIGURE = "4848";
export const NUMBERED_CCTP_NAME = `CCTP_Lot12_Plomberie_${CCTP_NAME_FIGURE}_logements`;
/** The same CCTP with every figure changed: what a reader is sent must not change with them. */
export const OTHER_CCTP_FIGURES: CctpFigures = { quantity: "9040", price: "77,10", count: "8126", cut: "6384" };
export const CCTP_RESERVATION_FIGURE = "5775";
/** The reservation raised from the CCTP that carries no quantity: a reading is told it. */
export const CCTP_RESERVATION = { question: "Le CCTP impose-t-il des colliers isophoniques ?", answer: "Oui, sur tous les réseaux apparents." };
/** The reservation a member typed without naming a piece. */
export const MEMBER_RESERVATION = { question: "Quelle hauteur sous plafond retenir au RDC ?", answer: "2,70 m, le DN 40 passe en apparent." };

/** Every figure a reader must never read, whatever the form of the DPGF and of the CCTP. */
export function forbiddenFigures(figures: DocumentaryFigures = DPGF_FIGURES, cctp: CctpFigures = CCTP_FIGURES) {
  return [figures.quantity, figures.decimal, figures.price, DPGF_NAME_FIGURE, ANNEX_FIGURE, ANNEX_NAME_FIGURE, DPGF_RESERVATION_FIGURE,
    cctp.quantity, cctp.price, cctp.count, cctp.cut, CCTP_RESERVATION_FIGURE, CCTP_NAME_FIGURE];
}

type Piece = { id: string; name: string; kind: "dpgf" | "cctp" | "other"; mime: string | null; bytes: Buffer };

const DPGF_ROWS = (figures: DocumentaryFigures) => [
  ["Désignation", "Quantité", "Unité", "PU HT"],
  ["Tube PVC évacuation", figures.quantity, "ml", figures.price],
  ["Raccord", figures.decimal, "u", "12,00"],
];

/** The fictional DPGF in one of the forms a dossier holds, with these figures. */
export async function fictionalDpgf(form: "csv" | "workbook" | "pdf", figures: DocumentaryFigures = DPGF_FIGURES): Promise<Piece> {
  const base = { id: "aaaaaaaa-0000-4000-8000-0000000000d1", kind: "dpgf" as const };
  const rows = DPGF_ROWS(figures);
  if (form === "csv") {
    return { ...base, name: `DPGF lot ${DPGF_NAME_FIGURE}.csv`, mime: "text/csv",
      bytes: Buffer.from(rows.map((row) => row.join(";")).join("\n"), "utf8") };
  }
  if (form === "workbook") {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "DPGF");
    return { ...base, name: `DPGF lot ${DPGF_NAME_FIGURE}.xlsx`, mime: null,
      bytes: Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })) };
  }
  return { ...base, name: `DPGF lot ${DPGF_NAME_FIGURE}.pdf`, mime: "application/pdf",
    bytes: await printedPdf(rows.map((row) => row.join(" "))) };
}

/** An unclassified annex of the dossier: a price schedule in text. */
export function fictionalAnnex(): Piece {
  return { id: "aaaaaaaa-0000-4000-8000-0000000000d2", kind: "other", name: `Bordereau ${ANNEX_NAME_FIGURE}.txt`, mime: "text/plain",
    bytes: Buffer.from(`Bordereau de prix : tube ${ANNEX_FIGURE} ml.`, "utf8") };
}

/**
 * The fictional CCTP, as a PDF or a text of six lines: a prescription, then a planned quantity, a price and a number of
 * ouvrages in passages of their own, and a length cut from its unit by a line break (Latin-1 characters, which the PDF
 * prints). As a `scan`: a PDF of one page without any text. `name`: its file name, without its extension.
 */
export async function fictionalCctp(form: "pdf" | "text" | "scan" = "pdf", figures: CctpFigures = CCTP_FIGURES, name = "CCTP plomberie"): Promise<Piece> {
  const text = [`CCTP plomberie : canalisations en PVC, ${CCTP_PRESCRIPTION}.`,
    `Prévoir ${figures.quantity} m de tube PVC en vide sanitaire.`,
    `Tube PVC : ${figures.price} EUR HT le mètre.`,
    `Bouches d'extraction ${figures.count} x 30 m3/h.`,
    `Tube cuivre Ø 22 x ${figures.cut}`, "m en vide sanitaire."].join("\n");
  const base = { id: "aaaaaaaa-0000-4000-8000-0000000000d3", kind: "cctp" as const };
  if (form === "scan") {
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    return { ...base, name: `${name}.pdf`, mime: "application/pdf", bytes: Buffer.from(await pdf.save()) };
  }
  return form === "pdf" ? { ...base, name: `${name}.pdf`, mime: "application/pdf", bytes: await printedPdf([text]) }
    : { ...base, name: `${name}.txt`, mime: "text/plain", bytes: Buffer.from(text, "utf8") };
}

/** The fictional plan, each page printing its own label after what the plan says of the pipe. */
export async function fictionalPlan(pages = 1) {
  return printedPdf(Array.from({ length: pages }, (_, index) => `PLAN RDC ${PLAN_PRINT} feuille ${index + 1}`));
}

type Ids = { tenantId: string; projectId: string; planSetId: string };
const UPLOAD_ID = "aaaaaaaa-0000-4000-8000-0000000000e0";
const FICTIONAL_PLAN_FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * The dossier as the worker's client serves it, and the sources of a preparation that retains every piece: the plan of
 * the plan set and each written piece, active, confirmed, digested.
 */
export function fictionalDossier(ids: Ids, input: { plan: Buffer; pieces: readonly Piece[] }) {
  const documents = input.pieces.map((piece) => ({
    id: piece.id, tenant_id: ids.tenantId, project_id: ids.projectId, upload_id: UPLOAD_ID, file_name: piece.name,
    storage_path: `${ids.tenantId}/${ids.projectId}/${UPLOAD_ID}/${piece.id}/${piece.kind}`, size_bytes: piece.bytes.byteLength,
    mime_type: piece.mime, document_kind: piece.kind, updated_at: "2026-12-01T08:00:00.000Z", extracted_metadata: { revision: "A" },
    upload_status: "uploaded", deleted_at: null, deletion_token: null,
  }));
  const planFile = {
    id: FICTIONAL_PLAN_FILE_ID, tenant_id: ids.tenantId, plan_set_id: ids.planSetId,
    file_path: `${ids.tenantId}/${ids.planSetId}/plan-rdc.pdf`, file_name: "Plan RDC.pdf", file_type: "application/pdf",
    file_size_bytes: input.plan.byteLength, file_hash: null, page_count: null, updated_at: "2026-12-01T08:00:00.000Z",
    metadata: { revision: "A" } as Record<string, unknown>,
  };
  const sources: TakeoffPreparationSource[] = [
    { ...toPreparationPlanSource(planFile), active: true, confirmed: true, content_hash: sha256(input.plan) },
    ...documents.map((document, index) => ({ ...toPreparationIntakeSource(document), active: true, confirmed: true,
      content_hash: sha256(input.pieces[index].bytes) })),
  ];
  const stored = new Map<string, Buffer>([[planFile.file_path, input.plan],
    ...documents.map((document, index) => [document.storage_path, input.pieces[index].bytes] as [string, Buffer])]);
  return {
    documents, planFile, sources,
    /** Handlers for `createSupabaseFake`: the dossier's rows by the query's filters, a stored file by its path. */
    tables: {
      affaire_intake_documents: (query: FakeQuery) => servedRows(documents, query),
      plan_files: (query: FakeQuery) => servedRows([planFile], query),
    },
    download: (call: Pick<FakeStorageCall, "paths">) => {
      const bytes = stored.get(call.paths[0]);
      return bytes ? { data: new Blob([Uint8Array.from(bytes)]), error: null } : { data: null, error: { message: "Object not found" } };
    },
  };
}

/**
 * A member's confirmed preparation of these sources: its scope typed by the member, a reservation the member typed
 * without a piece, one raised from the DPGF when the dossier has one, and two raised from the CCTP when it has one: one
 * that carries a planned quantity, one that carries none.
 */
export function fictionalPreparationSnapshot(sources: TakeoffPreparationSource[], options: {
  objective?: TakeoffObjective; adjust?: (preparation: TakeoffPreparation) => void } = {}) {
  const preparation = createEmptyTakeoffPreparation();
  const dpgf = sources.find((source) => source.kind === "dpgf");
  const cctp = sources.find((source) => source.kind === "cctp");
  preparation.objective = options.objective ?? (dpgf ? ["extract_quantities", "compare_dpgf"] : "extract_quantities");
  preparation.objective_confirmed = true;
  preparation.scope.inclusions = [`Réseaux ${PLAN_PRINT} du RDC`];
  preparation.scope.confirmed = true;
  preparation.sources = sources;
  // Several objectives use each ouvrage's own unit.
  if (Array.isArray(preparation.objective)) preparation.conventions.unit_mode = "per_item";
  else preparation.conventions.unit = "ml";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  preparation.unknowns = [
    { id: "membre-hauteur", ...MEMBER_RESERVATION, impact: "reservation", status: "answered", responsible: "Camille Fictive",
      source_document_id: null, page: null },
    ...(dpgf ? [{ id: "dpgf-quantite", question: `La DPGF prévoit ${DPGF_RESERVATION_FIGURE} ml de tube : est-ce le marché ?`,
      answer: `Oui, ${DPGF_RESERVATION_FIGURE} ml.`, impact: "reservation" as const, status: "answered" as const,
      responsible: "Camille Fictive", source_document_id: dpgf.document_id, page: null }] : []),
    ...(cctp ? [
      { id: "cctp-quantite", question: `Le CCTP prévoit ${CCTP_RESERVATION_FIGURE} m de tube : est-ce le marché ?`, answer: "Oui.",
        impact: "reservation" as const, status: "answered" as const, responsible: "Camille Fictive", source_document_id: cctp.document_id, page: null },
      { id: "cctp-colliers", ...CCTP_RESERVATION, impact: "reservation" as const, status: "answered" as const,
        responsible: "Camille Fictive", source_document_id: cctp.document_id, page: null },
    ] : []),
  ];
  options.adjust?.(preparation);
  return createTakeoffPreparationSnapshot({ preparation, revision: 1, confirmedBy: "11111111-1111-4111-8111-111111111111",
    confirmedAt: "2026-12-01T09:00:00.000Z" });
}
