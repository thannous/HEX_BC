import { decodeEmail, emailEvidence, MailReadError } from "@/lib/email/message";
import { readPowerPoint } from "./intake-powerpoint";
import { StringDecoder } from "node:string_decoder";
import { validateXlsxArchiveBudget } from "@/lib/affaires/intake-office-archive";
import { isIntakeEmail, getAffaireIntakeFileExtension, isMimeTypeSupportedForAiClassification } from "@/lib/affaires/intake";
import type { StructuredCallFile } from "@/lib/ai/structured-call";
import { withReadableCsvEncoding } from "@/lib/imports/csv-encoding";
import { readWordText, WordReadError, isWordFile } from "@/lib/affaires/intake-word-reader";

const TEXT_SNIPPET_MAX_LENGTH = 12_000;
const TEXT_DECODE_BYTES = 32 * 1024;
const SPREADSHEET_MAX_INPUT_BYTES = 10 * 1024 * 1024;
const SPREADSHEET_MAX_SHEETS = 32;
const SPREADSHEET_MAX_ROWS_PER_SHEET = 20;
const ZIP_LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;

export function validateSpreadsheetBudget(fileName: string, bytes: ArrayBuffer) {
  if (bytes.byteLength > SPREADSHEET_MAX_INPUT_BYTES) {
    throw new Error("Le classeur depasse la taille maximale d'analyse de 10 Mo.");
  }

  const buffer = Buffer.from(bytes);
  const extension = getAffaireIntakeFileExtension(fileName);
  const isZipWorkbook =
    buffer.length >= 4 &&
    buffer.readUInt32LE(0) === ZIP_LOCAL_FILE_HEADER_SIGNATURE;
  if (extension === "xlsx" && !isZipWorkbook) {
    throw new Error("Archive XLSX invalide.");
  }
  if (isZipWorkbook) {
    validateXlsxArchiveBudget(buffer);
  }
}

export async function buildSpreadsheetSnippet(fileName: string, bytes: ArrayBuffer) {
  validateSpreadsheetBudget(fileName, bytes);
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(Buffer.from(withReadableCsvEncoding(bytes)), {
    type: "buffer",
    // Keep CSV fields as entered, including decimal commas and leading zeros.
    raw: true,
    // SheetNames still covers the complete workbook for the sheet budget.
    sheets: [0, 1, 2],
    sheetRows: SPREADSHEET_MAX_ROWS_PER_SHEET,
  });
  if (workbook.SheetNames.length > SPREADSHEET_MAX_SHEETS) {
    throw new Error(`Le classeur depasse ${SPREADSHEET_MAX_SHEETS} feuilles.`);
  }
  const lines: string[] = [`Workbook: ${fileName}`];

  for (const sheetName of workbook.SheetNames.slice(0, 3)) {
    const worksheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<(string | number | boolean | null)[]>(
      worksheet,
      {
        header: 1,
        blankrows: false,
      }
    );

    lines.push(`Sheet: ${sheetName}`);

    for (const row of rows.slice(0, 12)) {
      const normalizedRow = row
        .map((cell) =>
          cell === null || cell === undefined ? "" : String(cell).trim()
        )
        .filter((cell) => cell.length > 0)
        .join(" | ");

      if (normalizedRow.length > 0) {
        lines.push(normalizedRow);
      }
    }
  }

  return lines.join("\n").slice(0, TEXT_SNIPPET_MAX_LENGTH);
}

// Match UTF-8 decode → trim → slice, even when the cut falls in a run
// of spaces. A later non-space makes those spaces part of the excerpt.
export function createIntakeTextSnippet() {
  const decoder = new StringDecoder("utf8");
  let snippet = "";
  let complete = false;

  function append(text: string) {
    const next = snippet ? snippet + text : text.trimStart();
    complete = next.length >= TEXT_SNIPPET_MAX_LENGTH && next.trimEnd().length >= TEXT_SNIPPET_MAX_LENGTH;
    snippet = next.slice(0, TEXT_SNIPPET_MAX_LENGTH);
  }

  return {
    write(bytes: Uint8Array) {
      for (let offset = 0; offset < bytes.length && !complete; offset += TEXT_DECODE_BYTES) {
        append(decoder.write(bytes.subarray(offset, offset + TEXT_DECODE_BYTES)));
      }
    },
    finish() {
      if (!complete) append(decoder.end());
      // The former UTF-8 round trip replaced a final unpaired surrogate.
      return (complete ? snippet : snippet.trimEnd()).toWellFormed();
    },
  };
}

function encodeTextSnippet(snippet: string, mimeType = "text/plain"): StructuredCallFile | null {
  if (snippet.length === 0) {
    return null;
  }

  return {
    data: Buffer.from(snippet, "utf8").toString("base64"),
    mimeType,
  };
}

function buildTextFilePayload(text: string, mimeType?: string) {
  return encodeTextSnippet(text.trim().slice(0, TEXT_SNIPPET_MAX_LENGTH), mimeType);
}

export type ClassificationPayload = StructuredCallFile & {
  issues?: string[];
  mailText?: string;
  deck?: Awaited<ReturnType<typeof readPowerPoint>>;
};

export async function buildClassificationFilePayload(input: {
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer;
  readScans?: boolean;
  onPdfCover?: (text: string) => void;
}): Promise<ClassificationPayload | null> {
  const normalizedMimeType = input.mimeType.trim().toLowerCase();
  const extension = getAffaireIntakeFileExtension(input.fileName);

  if (isIntakeEmail(input.fileName, normalizedMimeType)) {
    const mail = await decodeEmail(input.bytes);
    if (!mail.text) throw new MailReadError("Ce courriel ne contient que des pièces jointes. Analysez les pièces déposées séparément.");
    const text = emailEvidence(mail);
    const mailText = text.slice(0, TEXT_SNIPPET_MAX_LENGTH).toWellFormed();
    return { ...encodeTextSnippet(mailText)!, mailText, issues: [
      ...(mail.attachments.length ? ["Seul le message est lu. Les pièces jointes sont à vérifier séparément."] : []),
      ...(text.length > mailText.length ? ["Lecture limitée aux 12 000 premiers caractères du courriel."] : []),
    ] };
  }

  if (extension === "pptx") {
    const deck = await readPowerPoint(input.bytes, input.readScans !== false);
    return { ...encodeTextSnippet(deck.text)!, deck, issues: deck.issues };
  }

  if (isWordFile(input.fileName, normalizedMimeType)) {
    const extracted = await readWordText(input.bytes);
    const file = buildTextFilePayload(extracted.text);
    if (!file) throw new WordReadError("WORD_EMPTY");
    return { ...file, issues: ["Analyse fondée sur le texte Word extrait ; les images et certaines zones de texte ne sont pas lues.",
      ...(extracted.truncated ? ["Analyse Word limitée aux 12 000 premiers caractères lisibles."] : [])] };
  }

  if (
    normalizedMimeType === "application/vnd.ms-excel" ||
    normalizedMimeType ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    extension === "xls" ||
    extension === "xlsx"
  ) {
    const snippet = await buildSpreadsheetSnippet(input.fileName, input.bytes);
    return buildTextFilePayload(snippet);
  }

  if (
    normalizedMimeType === "text/plain" ||
    normalizedMimeType === "text/csv" ||
    extension === "txt" ||
    extension === "csv"
  ) {
    const type = normalizedMimeType === "text/csv" ? "text/csv" : "text/plain";
    if (input.bytes.byteLength <= TEXT_DECODE_BYTES) {
      return buildTextFilePayload(Buffer.from(input.bytes).toString("utf8"), type);
    }
    const snippet = createIntakeTextSnippet();
    snippet.write(new Uint8Array(input.bytes));
    return encodeTextSnippet(snippet.finish(), type);
  }

  if (input.readScans === false && normalizedMimeType.startsWith("image/")) return null;
  if (input.readScans === false && normalizedMimeType === "application/pdf") {
    const { renderPdfPages } = await import("@/lib/pdf/page-render-server");
    const result = await renderPdfPages(input.bytes, { pages: [1, 2], image: null, maxTextCharsPerPage: TEXT_SNIPPET_MAX_LENGTH });
    input.onPdfCover?.(result.pages.find(page => page.page === 1)?.text ?? "");
    return buildTextFilePayload(result.pages.map(page => page.text).join("\n"));
  }
  if (isMimeTypeSupportedForAiClassification(normalizedMimeType)) {
    return {
      data: Buffer.from(input.bytes).toString("base64"),
      mimeType: normalizedMimeType,
    };
  }

  return null;
}
