import { stripAccents } from "@/lib/text/fold";

import { isPriceCorrectionsHeader } from "./price-corrections-header";

const HEADER_KEYWORDS = new Set([
  "description",
  "designation",
  "quantite",
  "qte",
  "qty",
  "unite",
  "unit",
  "prix",
  "pu",
  "total",
  "montant",
  "famille",
  "lot",
  "commentaire",
  "code",
  "reference",
  "ref",
  "fo",
  "mo",
]);

function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

function tokenize(value: string): string[] {
  return stripAccents(value.toLowerCase())
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function isNumericLike(value: string): boolean {
  const compact = value.replace(/\s+/g, "");
  if (compact.length === 0) return false;
  return /^[-+]?[\d.,]+(?:[%€$])?$/.test(compact);
}

function scoreHeaderCandidate(row: unknown[], rowIndex: number): number {
  const cells = row.map(normalizeCell);
  const nonEmpty = cells.filter((cell) => cell.length > 0);
  const nonEmptyCount = nonEmpty.length;

  if (nonEmptyCount === 0) {
    return Number.NEGATIVE_INFINITY;
  }

  const tokenSet = new Set<string>();
  let keywordCellCount = 0;
  nonEmpty.forEach((cell) => {
    const tokens = tokenize(cell);
    tokens.forEach((token) => tokenSet.add(token));
    if (tokens.some((token) => HEADER_KEYWORDS.has(token))) {
      keywordCellCount += 1;
    }
  });

  const keywordHits = Array.from(tokenSet).filter((token) =>
    HEADER_KEYWORDS.has(token)
  ).length;

  const numericLikeCount = nonEmpty.filter((cell) => isNumericLike(cell)).length;
  // Quantities/prices plus vocabulary confined to one description are data,
  // even when that description happens to mention a header word.
  const hasDataVocabulary = numericLikeCount >= 2 && keywordCellCount === 1;
  const textLikeCount = nonEmptyCount - numericLikeCount;
  const uniqueCount = new Set(nonEmpty).size;
  const maxCellLength = nonEmpty.reduce(
    (max, cell) => Math.max(max, cell.length),
    0
  );

  let score = 0;

  // Keep row density helpful but not dominant; dense rows without header clues
  // should not outrank a true (sometimes sparse) header row.
  score += Math.min(nonEmptyCount, 12) * 2;
  score += (uniqueCount / nonEmptyCount) * 6;
  if (!hasDataVocabulary) score += keywordHits * 12;
  score += textLikeCount * 2;
  score -= numericLikeCount * 6;
  score -= Math.min(rowIndex, 40) * 0.1;

  if (keywordHits === 0) {
    // Dense rows with no header vocabulary are usually data rows.
    score -= Math.max(0, nonEmptyCount - 2) * 4;

    if (textLikeCount >= 3 && numericLikeCount === 0) {
      score -= 6;
    }
  }

  if (keywordHits >= 2 && !hasDataVocabulary) {
    score += 8;
  }

  if (nonEmptyCount === 1) {
    score -= 12;
  }

  if (nonEmptyCount <= 2 && maxCellLength > 35) {
    score -= 10;
  }

  const joinedTokens = Array.from(tokenSet).join(" ");
  if (
    nonEmptyCount <= 2 &&
    /\b(dpgf|projet|devis|bordereau)\b/.test(joinedTokens)
  ) {
    score -= 12;
  }

  return score;
}

function firstNonEmptyRowIndex(matrix: unknown[][]): number {
  for (let index = 0; index < matrix.length; index += 1) {
    const row = Array.isArray(matrix[index]) ? matrix[index] : [];
    if (row.some((cell) => normalizeCell(cell).length > 0)) {
      return index;
    }
  }
  return 0;
}

function hasNonEmptyCell(row: unknown[]): boolean {
  return row.some((cell) => normalizeCell(cell).length > 0);
}

export function normalizeHeaderRowNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;

  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1) return null;
    return value;
  }

  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed)) return null;

  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1) return null;
  return parsed;
}

export function detectHeaderRowIndex(matrix: unknown[][]): number {
  if (matrix.length === 0) return 0;

  let bestIndex = -1;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
    const row = Array.isArray(matrix[rowIndex]) ? matrix[rowIndex] : [];
    const score = scoreHeaderCandidate(row, rowIndex);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = rowIndex;
    }
  }

  if (bestIndex >= 0 && Number.isFinite(bestScore)) {
    return bestIndex;
  }

  return firstNonEmptyRowIndex(matrix);
}

export function resolveHeaderRowIndex(
  matrix: unknown[][],
  options?: { headerRowNumber?: number | null }
): number {
  if (matrix.length === 0) return 0;

  const manualHeaderRow = normalizeHeaderRowNumber(options?.headerRowNumber);
  if (manualHeaderRow !== null) {
    const manualIndex = manualHeaderRow - 1;
    if (manualIndex < 0 || manualIndex >= matrix.length) {
      throw new Error(
        `La ligne d'en-tête ${manualHeaderRow} est hors limites pour ce fichier.`
      );
    }

    const row = Array.isArray(matrix[manualIndex]) ? matrix[manualIndex] : [];
    if (!hasNonEmptyCell(row)) {
      throw new Error(`La ligne d'en-tête ${manualHeaderRow} est vide.`);
    }

    return manualIndex;
  }

  // The messages of our own corrections file hold more header words than its header does.
  const correctionsIndex = matrix.findIndex(isPriceCorrectionsHeader);
  if (correctionsIndex >= 0) return correctionsIndex;

  return detectHeaderRowIndex(matrix);
}
