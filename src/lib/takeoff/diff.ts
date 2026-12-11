import type {
  TakeoffDiffAddedEntry,
  TakeoffDiffChangedEntry,
  TakeoffDiffField,
  TakeoffDiffMatchStrategy,
  TakeoffDiffRemovedEntry,
  TakeoffDiffUnchangedEntry,
  TakeoffJobCompareSummary,
  TakeoffJobItem,
} from "@/lib/takeoff/types";
import { levenshteinDistance, normalizeCompareText } from "@/lib/text/fuzzy-compare";

export const TAKEOFF_COMPARE_DEFAULT_THRESHOLD = 0.8;
import {
  TAKEOFF_COMPARE_MAX_THRESHOLD,
  TAKEOFF_COMPARE_MIN_THRESHOLD,
} from "@/lib/takeoff/limits";
import { toNonEmptyString } from "@/lib/value-guards";

export { TAKEOFF_COMPARE_MAX_THRESHOLD, TAKEOFF_COMPARE_MIN_THRESHOLD };

const EPSILON = 1e-9;

type TakeoffFieldConfig = {
  field: TakeoffDiffField["field"];
  label: string;
  kind: TakeoffDiffField["kind"];
};

type MatchedPair = {
  otherIndex: number;
  score: number;
  strategy: TakeoffDiffMatchStrategy;
};

type CandidateMatch = {
  baseIndex: number;
  otherIndex: number;
  score: number;
  strategy: TakeoffDiffMatchStrategy;
  pageDistance: number;
};

export type BuildTakeoffDiffInput = {
  baseItems: TakeoffJobItem[];
  otherItems: TakeoffJobItem[];
  threshold?: number;
};

export type BuildTakeoffDiffResult = {
  threshold: number;
  summary: TakeoffJobCompareSummary;
  added: TakeoffDiffAddedEntry[];
  removed: TakeoffDiffRemovedEntry[];
  changed: TakeoffDiffChangedEntry[];
  unchanged: TakeoffDiffUnchangedEntry[];
};

const TAKEOFF_DIFF_FIELDS: readonly TakeoffFieldConfig[] = [
  {
    field: "designation",
    label: "Désignation",
    kind: "text",
  },
  {
    field: "quantity",
    label: "Quantité",
    kind: "number",
  },
  {
    field: "unit",
    label: "Unité",
    kind: "text",
  },
  {
    field: "source_page",
    label: "Page source",
    kind: "number",
  },
  {
    field: "confidence",
    label: "Confiance",
    kind: "number",
  },
  {
    field: "evidence",
    label: "Preuve",
    kind: "text",
  },
] as const;

function normalizeDiffThreshold(value: number | undefined) {
  if (!Number.isFinite(value)) return TAKEOFF_COMPARE_DEFAULT_THRESHOLD;
  if ((value ?? 0) < TAKEOFF_COMPARE_MIN_THRESHOLD) return TAKEOFF_COMPARE_MIN_THRESHOLD;
  if ((value ?? 0) > TAKEOFF_COMPARE_MAX_THRESHOLD) return TAKEOFF_COMPARE_MAX_THRESHOLD;
  return Number((value ?? TAKEOFF_COMPARE_DEFAULT_THRESHOLD).toFixed(2));
}
function normalizeNumberValue(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

function getPageDistance(left: TakeoffJobItem, right: TakeoffJobItem) {
  if (
    typeof left.source_page === "number" &&
    Number.isFinite(left.source_page) &&
    typeof right.source_page === "number" &&
    Number.isFinite(right.source_page)
  ) {
    return Math.abs(left.source_page - right.source_page);
  }

  return Number.MAX_SAFE_INTEGER;
}

type ComparisonLine = { item: TakeoffJobItem; index: number; token: string };

function indexLine(item: TakeoffJobItem, index: number): ComparisonLine {
  return { item, index, token: normalizeCompareText(item.designation) };
}

function withPageToken(line: ComparisonLine): ComparisonLine {
  const page = normalizeNumberValue(line.item.source_page);
  return { ...line, token: line.token && page !== null ? `${line.token} p${page}` : "" };
}

function linesByLabel(lines: ComparisonLine[]) {
  const groups = new Map<string, ComparisonLine[]>();
  for (const line of lines) {
    if (!line.token) continue;
    const group = groups.get(line.token);
    if (group) group.push(line);
    else groups.set(line.token, [line]);
  }
  return groups;
}

function matchExactLabels(
  baseLines: ComparisonLine[],
  otherLines: ComparisonLine[],
  matchedByBase: Map<number, MatchedPair>,
  matchedOtherIndexes: Set<number>
) {
  function pair(base: ComparisonLine, other: ComparisonLine) {
    matchedByBase.set(base.index, { otherIndex: other.index, score: 1, strategy: "designation_fuzzy" });
    matchedOtherIndexes.add(other.index);
  }

  const otherGroups = linesByLabel(otherLines);
  for (const [label, bases] of linesByLabel(baseLines)) {
    const others = otherGroups.get(label);
    if (!others) continue;
    if (bases.length === 1 && others.length === 1) {
      pair(bases[0], others[0]);
      continue;
    }

    // For repeated labels, exact pairs on the same known page win all ties.
    // Pop the first available other index for each base in the original order.
    const byPage = new Map<number, ComparisonLine[]>();
    for (let i = others.length - 1; i >= 0; i--) {
      const other = others[i];
      const page = normalizeNumberValue(other.item.source_page);
      if (page === null) continue;
      const group = byPage.get(page);
      if (group) group.push(other);
      else byPage.set(page, [other]);
    }
    for (const base of bases) {
      const page = normalizeNumberValue(base.item.source_page);
      const other = page === null ? undefined : byPage.get(page)?.pop();
      if (other) pair(base, other);
    }
  }
}

export function computeTakeoffSimilarityRatio(left: string, right: string) {
  const maxLength = Math.max(left.length, right.length);
  if (maxLength === 0) return 1;

  const distance = levenshteinDistance(left, right);
  return 1 - distance / maxLength;
}

function buildCandidates(input: {
  baseLines: ComparisonLine[];
  otherLines: ComparisonLine[];
  threshold: number;
  strategy: TakeoffDiffMatchStrategy;
}): CandidateMatch[] {
  const candidates: CandidateMatch[] = [];

  for (const base of input.baseLines) {
    if (!base.token) continue;
    for (const other of input.otherLines) {
      if (!other.token) continue;
      const score = computeTakeoffSimilarityRatio(base.token, other.token);
      if (score + EPSILON < input.threshold) continue;

      candidates.push({
        baseIndex: base.index,
        otherIndex: other.index,
        score,
        strategy: input.strategy,
        pageDistance: getPageDistance(base.item, other.item),
      });
    }
  }

  candidates.sort((left, right) => {
    if (Math.abs(right.score - left.score) > EPSILON) {
      return right.score - left.score;
    }

    if (left.pageDistance !== right.pageDistance) {
      return left.pageDistance - right.pageDistance;
    }

    if (left.baseIndex !== right.baseIndex) {
      return left.baseIndex - right.baseIndex;
    }

    return left.otherIndex - right.otherIndex;
  });

  return candidates;
}

function assignGreedyMatches(input: {
  candidates: CandidateMatch[];
  matchedByBase: Map<number, MatchedPair>;
  matchedOtherIndexes: Set<number>;
}) {
  for (const candidate of input.candidates) {
    if (input.matchedByBase.has(candidate.baseIndex)) continue;
    if (input.matchedOtherIndexes.has(candidate.otherIndex)) continue;

    input.matchedByBase.set(candidate.baseIndex, {
      otherIndex: candidate.otherIndex,
      score: candidate.score,
      strategy: candidate.strategy,
    });
    input.matchedOtherIndexes.add(candidate.otherIndex);
  }
}

function getFieldComparableValue(
  item: TakeoffJobItem,
  field: TakeoffDiffField["field"]
): string | number | null {
  if (field === "designation") {
    return toNonEmptyString(item.designation);
  }

  if (field === "unit") {
    return toNonEmptyString(item.unit);
  }

  if (field === "evidence") {
    return toNonEmptyString(item.evidence);
  }

  if (field === "quantity") {
    return normalizeNumberValue(item.quantity);
  }

  if (field === "source_page") {
    return normalizeNumberValue(item.source_page);
  }

  return normalizeNumberValue(item.confidence);
}

function buildFieldDelta(baseItem: TakeoffJobItem, otherItem: TakeoffJobItem) {
  const delta: TakeoffDiffField[] = [];

  for (const fieldConfig of TAKEOFF_DIFF_FIELDS) {
    const beforeValue = getFieldComparableValue(baseItem, fieldConfig.field);
    const afterValue = getFieldComparableValue(otherItem, fieldConfig.field);

    if (fieldConfig.kind === "number") {
      if (beforeValue === afterValue) {
        continue;
      }
    } else {
      const normalizedBefore =
        typeof beforeValue === "string" ? normalizeCompareText(beforeValue) : "";
      const normalizedAfter =
        typeof afterValue === "string" ? normalizeCompareText(afterValue) : "";

      if (normalizedBefore === normalizedAfter) {
        continue;
      }
    }

    if (beforeValue === afterValue) {
      continue;
    }

    delta.push({
      field: fieldConfig.field,
      label: fieldConfig.label,
      kind: fieldConfig.kind,
      before_value: beforeValue,
      after_value: afterValue,
    });
  }

  return delta;
}

function toStableScore(score: number) {
  return Number(score.toFixed(4));
}

export function buildTakeoffDiff(input: BuildTakeoffDiffInput): BuildTakeoffDiffResult {
  const threshold = normalizeDiffThreshold(input.threshold);
  const { baseItems, otherItems } = input;
  const baseLines = baseItems.map(indexLine);
  const otherLines = otherItems.map(indexLine);
  const matchedByBase = new Map<number, MatchedPair>();
  const matchedOtherIndexes = new Set<number>();

  matchExactLabels(baseLines, otherLines, matchedByBase, matchedOtherIndexes);

  const remainingBase = baseLines.filter(line => !matchedByBase.has(line.index));
  const remainingOther = otherLines.filter(line => !matchedOtherIndexes.has(line.index));
  assignGreedyMatches({
    candidates: buildCandidates({
      baseLines: remainingBase,
      otherLines: remainingOther,
      threshold,
      strategy: "designation_fuzzy",
    }),
    matchedByBase,
    matchedOtherIndexes,
  });

  assignGreedyMatches({
    candidates: buildCandidates({
      baseLines: remainingBase.filter(line => !matchedByBase.has(line.index)).map(withPageToken),
      otherLines: remainingOther.filter(line => !matchedOtherIndexes.has(line.index)).map(withPageToken),
      threshold,
      strategy: "designation_plus_page_fuzzy",
    }),
    matchedByBase,
    matchedOtherIndexes,
  });

  const added: TakeoffDiffAddedEntry[] = [];
  const removed: TakeoffDiffRemovedEntry[] = [];
  const changed: TakeoffDiffChangedEntry[] = [];
  const unchanged: TakeoffDiffUnchangedEntry[] = [];

  for (let baseIndex = 0; baseIndex < baseItems.length; baseIndex += 1) {
    const baseItem = baseItems[baseIndex];
    if (!baseItem) continue;

    const matched = matchedByBase.get(baseIndex);
    if (!matched) {
      removed.push({
        key: `removed:${baseItem.id}`,
        change_type: "removed",
        base_item: baseItem,
      });
      continue;
    }

    const otherItem = otherItems[matched.otherIndex];
    if (!otherItem) {
      removed.push({
        key: `removed:${baseItem.id}`,
        change_type: "removed",
        base_item: baseItem,
      });
      continue;
    }

    const delta = buildFieldDelta(baseItem, otherItem);

    if (delta.length === 0) {
      unchanged.push({
        key: `unchanged:${baseItem.id}:${otherItem.id}`,
        change_type: "unchanged",
        base_item: baseItem,
        other_item: otherItem,
        match_score: toStableScore(matched.score),
        match_strategy: matched.strategy,
      });
      continue;
    }

    changed.push({
      key: `changed:${baseItem.id}:${otherItem.id}`,
      change_type: "changed",
      base_item: baseItem,
      other_item: otherItem,
      match_score: toStableScore(matched.score),
      match_strategy: matched.strategy,
      delta,
    });
  }

  for (let otherIndex = 0; otherIndex < otherItems.length; otherIndex += 1) {
    if (matchedOtherIndexes.has(otherIndex)) continue;

    const otherItem = otherItems[otherIndex];
    if (!otherItem) continue;

    added.push({
      key: `added:${otherItem.id}`,
      change_type: "added",
      other_item: otherItem,
    });
  }

  return {
    threshold,
    summary: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      unchanged: unchanged.length,
      total_base: baseItems.length,
      total_other: otherItems.length,
    },
    added,
    removed,
    changed,
    unchanged,
  };
}
