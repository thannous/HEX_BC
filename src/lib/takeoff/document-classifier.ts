import type { PlanFileListItem, TakeoffLevel } from "@/lib/takeoff/types";

export type TakeoffDocumentClass =
  | "structured"
  | "tabular_pdf"
  | "complex_plan"
  | "unsupported";

export type TakeoffRecommendationStrength = "high" | "low";

export type TakeoffRecommendationWarningCode =
  | "ambiguous_pdf"
  | "unsupported_override"
  | "mixed_pdf_signals";

export type TakeoffDocumentRecommendation = {
  documentClass: TakeoffDocumentClass;
  recommendedLevel: TakeoffLevel | null;
  compatibleLevels: TakeoffLevel[];
  recommendationStrength: TakeoffRecommendationStrength;
  warningCode: TakeoffRecommendationWarningCode | null;
  warningMessage: string | null;
  signals: {
    mimeType: string | null;
    extension: string;
    fileCount: number;
    totalPageCount: number | null;
    matchedTableHints: string[];
    matchedPlanHints: string[];
  };
};

type TakeoffFileSignal = {
  fileName: string;
  mimeType: string | null | undefined;
  pageCount?: number | null;
};

const STRUCTURED_EXTENSIONS = new Set(["csv", "xls", "xlsx"]);
const STRUCTURED_MIME_TYPES = new Set([
  "text/csv",
  "application/csv",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);
const PDF_EXTENSIONS = new Set(["pdf"]);
const PDF_MIME_TYPES = new Set(["application/pdf"]);

const TABLE_HINTS = [
  "dpgf",
  "bpu",
  "dqe",
  "bordereau",
  "quantitatif",
  "estimatif",
  "metre",
  "metrage",
  "tableau",
  "decompte",
  "decomposition",
];

const PLAN_HINTS = [
  "plan",
  "coupe",
  "facade",
  "façade",
  "elevation",
  "élévation",
  "rdc",
  "niveau",
  "masse",
  "implantation",
];

function normalizeString(value: string | null | undefined) {
  return value?.trim().toLowerCase() ?? "";
}

function getFileExtension(fileName: string) {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === trimmed.length - 1) {
    return "";
  }

  return trimmed.slice(lastDot + 1);
}

function collectHints(input: string, hints: string[]) {
  return hints.filter((hint) => input.includes(hint));
}

function toTotalPageCount(files: Array<TakeoffFileSignal>) {
  let sawPageCount = false;
  const total = files.reduce((sum, file) => {
    if (typeof file.pageCount === "number" && Number.isFinite(file.pageCount)) {
      sawPageCount = true;
      return sum + Math.max(0, Math.trunc(file.pageCount));
    }

    return sum;
  }, 0);

  return sawPageCount ? total : null;
}

function buildRecommendation(input: {
  documentClass: TakeoffDocumentClass;
  recommendationStrength: TakeoffRecommendationStrength;
  warningCode?: TakeoffRecommendationWarningCode | null;
  warningMessage?: string | null;
  signals: TakeoffDocumentRecommendation["signals"];
}): TakeoffDocumentRecommendation {
  return {
    documentClass: input.documentClass,
    // Plans are read at the detailed level only; a spreadsheet or an unknown file is read by no analysis.
    recommendedLevel: input.documentClass === "tabular_pdf" || input.documentClass === "complex_plan" ? "C" : null,
    compatibleLevels: ["C"],
    recommendationStrength: input.recommendationStrength,
    warningCode: input.warningCode ?? null,
    warningMessage: input.warningMessage ?? null,
    signals: input.signals,
  };
}

function classifyTakeoffSignals(files: Array<TakeoffFileSignal>) {
  const firstFile = files[0];
  const fileName = firstFile?.fileName ?? "";
  const extension = getFileExtension(fileName);
  const mimeType = normalizeString(firstFile?.mimeType);
  const totalPageCount = toTotalPageCount(files);
  const normalizedNames = files
    .map((file) => normalizeString(file.fileName))
    .join(" ");
  const matchedTableHints = collectHints(normalizedNames, TABLE_HINTS);
  const matchedPlanHints = collectHints(normalizedNames, PLAN_HINTS);
  const signals = {
    mimeType: mimeType || null,
    extension,
    fileCount: files.length,
    totalPageCount,
    matchedTableHints,
    matchedPlanHints,
  } satisfies TakeoffDocumentRecommendation["signals"];

  const isStructured =
    files.length === 1 &&
    (STRUCTURED_EXTENSIONS.has(extension) || STRUCTURED_MIME_TYPES.has(mimeType));
  if (isStructured) {
    return buildRecommendation({
      documentClass: "structured",
      recommendationStrength: "high",
      signals,
    });
  }

  const allPdfLike =
    files.length > 0 &&
    files.every((file) => {
      const currentExtension = getFileExtension(file.fileName);
      const currentMimeType = normalizeString(file.mimeType);
      return (
        PDF_EXTENSIONS.has(currentExtension) || PDF_MIME_TYPES.has(currentMimeType)
      );
    });

  if (!allPdfLike) {
    return buildRecommendation({
      documentClass: "unsupported",
      recommendationStrength: "low",
      warningCode: "unsupported_override",
      warningMessage:
        "Le document n'a pas été reconnu automatiquement. Vérifiez-le avant de lancer l'analyse.",
      signals,
    });
  }

  if (files.length > 1 || (totalPageCount !== null && totalPageCount > 6)) {
    return buildRecommendation({
      documentClass: "complex_plan",
      recommendationStrength: "high",
      warningCode:
        matchedTableHints.length > 0 && matchedPlanHints.length > 0
          ? "mixed_pdf_signals"
          : null,
      warningMessage:
        matchedTableHints.length > 0 && matchedPlanHints.length > 0
          ? "Le lot mélange des indices de tableaux et de plans."
          : null,
      signals,
    });
  }

  if (matchedPlanHints.length > 0 && matchedTableHints.length === 0) {
    return buildRecommendation({
      documentClass: "complex_plan",
      recommendationStrength: "high",
      signals,
    });
  }

  if (matchedTableHints.length > 0 && matchedPlanHints.length === 0) {
    return buildRecommendation({
      documentClass: "tabular_pdf",
      recommendationStrength: "high",
      signals,
    });
  }

  if (matchedPlanHints.length > 0 && matchedTableHints.length > 0) {
    return buildRecommendation({
      documentClass: "complex_plan",
      recommendationStrength: "high",
      warningCode: "mixed_pdf_signals",
      warningMessage:
        "Le PDF contient des indices de plans et de tableaux.",
      signals,
    });
  }

  return buildRecommendation({
    documentClass: "tabular_pdf",
    recommendationStrength: "low",
    warningCode: "ambiguous_pdf",
    warningMessage:
      "Le PDF reste ambigu : tableau ou plan.",
    signals,
  });
}

export function classifyTakeoffPlanSetSource(input: {
  files: Array<
    Pick<PlanFileListItem, "file_name" | "file_type" | "page_count"> | TakeoffFileSignal
  >;
}): TakeoffDocumentRecommendation {
  if (input.files.length === 0) {
    return buildRecommendation({
      documentClass: "unsupported",
      recommendationStrength: "low",
      warningCode: "unsupported_override",
      warningMessage:
        "Aucun fichier exploitable n'a été détecté dans ce jeu de plans.",
      signals: {
        mimeType: null,
        extension: "",
        fileCount: 0,
        totalPageCount: null,
        matchedTableHints: [],
        matchedPlanHints: [],
      },
    });
  }

  return classifyTakeoffSignals(
    input.files.map((file) => ({
      fileName: "fileName" in file ? file.fileName : file.file_name,
      mimeType: "mimeType" in file ? file.mimeType : file.file_type,
      pageCount:
        "pageCount" in file
          ? file.pageCount
          : "page_count" in file
            ? file.page_count
            : null,
    }))
  );
}
