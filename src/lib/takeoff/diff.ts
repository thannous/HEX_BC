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
import { commonLabelPrefix, labelCounts, mayMatchLabels, oneEditLabels, prepareLabelDistance } from "./label-distance";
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

function makeLabelIndex() {
  const tokens = new Map<string, string>();
  return (item: TakeoffJobItem, index: number): ComparisonLine => {
    let token = tokens.get(item.designation);
    if (token === undefined) {
      token = normalizeCompareText(item.designation);
      tokens.set(item.designation, token);
    }
    return { item, index, token };
  };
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

type PageQueue = { lines: ComparisonLine[]; next: number; page: number };
type ByPage = Map<number | null, PageQueue>;

function groupByPage(lines: ComparisonLine[]) {
  const pages: ByPage = new Map();
  for (const line of lines) {
    const page = normalizeNumberValue(line.item.source_page);
    const queue = pages.get(page);
    if (queue) queue.lines.push(line);
    else pages.set(page, { lines: [line], next: 0, page: page ?? Infinity });
  }
  return pages;
}

function gap(page: number, queue: PageQueue | undefined) {
  if (!queue) return Infinity;
  if (page === Infinity || queue.page === Infinity) return Number.MAX_SAFE_INTEGER;
  return Math.abs(page - queue.page);
}

// The remaining contenders for a label share one list of target pages. Each
// base walks outwards from its page, skipping exhausted queues. At a given
// distance the original base order wins, then the earliest available other
// index. Even for disjoint page ranges we never store the page cross product.
function matchByDistance(
  lines: ComparisonLine[],
  matches: Map<string, ByPage[]>,
  assign: (base: ComparisonLine, queues: PageQueue[]) => void
) {
  // Different base labels often compete for the same set of target
  // labels. Share the page ordering too, including when several labels
  // tie. Options are always in the original target-label order.
  const byToken = new Map<string, PageQueue[]>();
  const targets = new Map<string | ByPage, PageQueue[]>();
  const ids = new Map<ByPage, number>();
  function queueId(pages: ByPage) {
    if (!ids.has(pages)) ids.set(pages, ids.size);
    return ids.get(pages)!;
  }
  const pending = lines.map(base => {
    let queues = byToken.get(base.token);
    if (!queues) {
      const options = matches.get(base.token)!;
      const key = options.length === 1 ? options[0] : options.map(queueId).join(",");
      queues = targets.get(key);
      if (!queues) {
        queues = options.flatMap(pages => [...pages.values()])
          .filter(q => q.next < q.lines.length)
          .sort((a, b) => a.page - b.page);
        targets.set(key, queues);
      }
      byToken.set(base.token, queues);
    }
    const page = normalizeNumberValue(base.item.source_page) ?? Infinity;
    let low = 0, high = queues.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (queues[mid].page < page) low = mid + 1;
      else high = mid;
    }
    return { base, queues, left: low - 1, right: low, page };
  });

  let distance = 0;
  while (pending.length) {
    let next = Infinity;
    let count = 0;
    for (const cursor of pending) {
      const { base, queues, page } = cursor;
      while (cursor.left >= 0 && queues[cursor.left].next === queues[cursor.left].lines.length) cursor.left--;
      while (cursor.right < queues.length && queues[cursor.right].next === queues[cursor.right].lines.length) cursor.right++;
      const nearest = Math.min(gap(page, queues[cursor.left]), gap(page, queues[cursor.right]));
      if (nearest === Infinity) continue;
      if (nearest !== distance) {
        pending[count++] = cursor;
        next = Math.min(next, nearest);
        continue;
      }
      const tied: PageQueue[] = [];
      for (let i = cursor.left; gap(page, queues[i]) === distance; i--) tied.push(queues[i]);
      for (let i = cursor.right; gap(page, queues[i]) === distance; i++) tied.push(queues[i]);
      assign(base, tied);
    }
    pending.length = count;
    distance = next;
  }
}

/** All occurrences of a label have the same score. Retain one edge per
 * qualifying label pair, rather than one per pair of occurrences. */
function assignGreedyMatches(input: {
  baseLines: ComparisonLine[];
  otherLines: ComparisonLine[];
  threshold: number;
  strategy: TakeoffDiffMatchStrategy;
  matchedByBase: Map<number, MatchedPair>;
  matchedOtherIndexes: Set<number>;
}, firstPass = true) {
  if (!input.baseLines.length || !input.otherLines.length) return;
  const bases = linesByLabel(input.baseLines);
  const others = [...linesByLabel(input.otherLines)].map(([token, lines]) => ({ token, pages: groupByPage(lines) }));
  if (!bases.size || !others.length) return;
  const labels = others.map(o => o.token);
  const first = commonLabelPrefix(bases, labels);
  const suffixes = first ? labels.map(t => t.slice(first)) : labels;
  // At this threshold an accepted one-edit pair has length L >= 4.
  // Any competing pair sharing either endpoint with d >= 2 edits scores
  // at most 1 - d/(L+d) <= 1 - 2/(L+2), strictly below 1 - 1/L.
  // Resolve exact and one-edit pairs first, retaining all original ties.
  const close = firstPass && input.threshold >= 0.7 ? oneEditLabels(bases, labels, first) : undefined;
  // After stripping a common prefix, the exact comparison is already
  // cheap. The character bound pays off on large, disparate lists.
  const counts = !close && first === 0 && input.threshold >= 0.7 && others.length >= 192
    ? suffixes.map(labelCounts) : undefined;
  const scores = new Map<number, Map<string, ByPage[]>>();
  for (const token of bases.keys()) {
    const suffix = token.slice(first);
    const mask = counts ? labelCounts(suffix) : undefined;
    const distance = close ? undefined : prepareLabelDistance(suffix);
    const choices = close?.get(token);
    const count = close ? choices?.length ?? 0 : others.length;
    for (let i = 0; i < count; i++) {
      const index = choices ? choices[i] : i;
      const other = others[index];
      const length = Math.max(token.length, other.token.length);
      const limit = Math.floor((1 - input.threshold + EPSILON) * length);
      if (Math.abs(token.length - other.token.length) > limit) continue;
      if (mask && counts && !mayMatchLabels(mask, counts[index], limit)) continue;
      const edits = distance ? distance(suffixes[index], limit) : Number(other.token !== token);
      if (edits > limit) continue;
      const score = 1 - edits / length;
      if (score + EPSILON < input.threshold) continue;
      let matches = scores.get(score);
      if (!matches) scores.set(score, matches = new Map());
      const list = matches.get(token);
      if (list) list.push(other.pages);
      else matches.set(token, [other.pages]);
    }
  }

  const orderedScores = [...scores].sort(([a], [b]) => b - a);
  // Very long archived labels can give distinct ratios within the original
  // tie tolerance. A pairwise tolerance isn't transitive, so it cannot be
  // replaced by rounding scores. Restore the original order in this rare case.
  if (orderedScores.some(([score], i) => i > 0 && orderedScores[i - 1][0] - score <= EPSILON)) {
    const pairs: { base: ComparisonLine; other: ComparisonLine; score: number }[] = [];
    for (const [score, matches] of orderedScores) {
      for (const [token, options] of matches) {
        for (const base of bases.get(token)!) {
          for (const pages of options) {
            for (const queue of pages.values()) {
              for (const other of queue.lines) pairs.push({ base, other, score });
            }
          }
        }
      }
    }
    const byIndex = (a: typeof pairs[number], b: typeof pairs[number]) =>
      a.base.index - b.base.index || a.other.index - b.other.index;
    pairs.sort(byIndex);
    pairs.sort((a, b) => Math.abs(a.score - b.score) > EPSILON ? b.score - a.score :
      getPageDistance(a.base.item, a.other.item) - getPageDistance(b.base.item, b.other.item) || byIndex(a, b));
    for (const { base, other, score } of pairs) {
      if (input.matchedByBase.has(base.index) || input.matchedOtherIndexes.has(other.index)) continue;
      input.matchedByBase.set(base.index, { otherIndex: other.index, score, strategy: input.strategy });
      input.matchedOtherIndexes.add(other.index);
    }
    return;
  }

  for (const [score, matches] of orderedScores) {
    // At equal score, nearest page wins, then original base index, then
    // original other index. Queue heads always hold the first available index.
    const active: ComparisonLine[] = [];
    for (const token of matches.keys()) {
      for (const line of bases.get(token)!) {
        if (!input.matchedByBase.has(line.index)) active.push(line);
      }
    }
    if (!active.length) continue;
    active.sort((a, b) => a.index - b.index);
    const assign = (base: ComparisonLine, queues: PageQueue[]) => {
      let best: PageQueue | undefined;
      for (const queue of queues) {
        const head = queue.lines[queue.next];
        if (head && (!best || head.index < best.lines[best.next].index)) best = queue;
      }
      if (!best) return;
      const otherIndex = best.lines[best.next++].index;
      input.matchedByBase.set(base.index, { otherIndex, score, strategy: input.strategy });
      input.matchedOtherIndexes.add(otherIndex);
    };

    // When all bases share their label and page (often unknown), every
    // occurrence sees the same ranking. Consume it once in base order.
    const common = matches.size === 1 ? matches.get(active[0].token)! : null;
    if (common && active.length > 1 &&
        active.every(line => line.item.source_page === active[0].item.source_page)) {
      const ordered: { queue: PageQueue; index: number; distance: number }[] = [];
      const page = normalizeNumberValue(active[0].item.source_page) ?? Infinity;
      for (const choices of common) {
        for (const queue of choices.values()) {
          const distance = gap(page, queue);
          for (let i = queue.next; i < queue.lines.length; i++) {
            ordered.push({ queue, index: queue.lines[i].index, distance });
          }
        }
      }
      ordered.sort((a, b) => a.distance - b.distance || a.index - b.index);
      for (let i = 0; i < Math.min(active.length, ordered.length); i++) assign(active[i], [ordered[i].queue]);
      continue;
    }
    // Check exact pages before expanding a label into its target pages.
    // When all bases share a multi-label ranking, the sweep below can find
    // distance zero without probing every target label for every base.
    if (!common || common.length === 1) {
      for (const base of active) {
        const page = normalizeNumberValue(base.item.source_page);
        if (page === null) continue;
        const queues: PageQueue[] = [];
        for (const pages of matches.get(base.token)!) {
          const queue = pages.get(page);
          if (queue) queues.push(queue);
        }
        assign(base, queues);
      }
    }
    matchByDistance(active.filter(base => !input.matchedByBase.has(base.index)), matches, assign);
  }
  if (close) assignGreedyMatches({
    ...input,
    baseLines: input.baseLines.filter(line => !input.matchedByBase.has(line.index)),
    otherLines: input.otherLines.filter(line => !input.matchedOtherIndexes.has(line.index)),
  }, false);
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

function buildFieldDelta(base: ComparisonLine, other: ComparisonLine) {
  const delta: TakeoffDiffField[] = [];

  for (const fieldConfig of TAKEOFF_DIFF_FIELDS) {
    const beforeValue = getFieldComparableValue(base.item, fieldConfig.field);
    const afterValue = getFieldComparableValue(other.item, fieldConfig.field);
    if (beforeValue === afterValue) continue;
    if (fieldConfig.field === "designation") {
      if (base.token === other.token) continue;
    } else if (fieldConfig.kind === "text") {
      const left = typeof beforeValue === "string" ? normalizeCompareText(beforeValue) : "";
      const right = typeof afterValue === "string" ? normalizeCompareText(afterValue) : "";
      if (left === right) continue;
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
  return score === 1 ? score : Number(score.toFixed(4));
}

export function buildTakeoffDiff(input: BuildTakeoffDiffInput): BuildTakeoffDiffResult {
  const threshold = normalizeDiffThreshold(input.threshold);
  const { baseItems, otherItems } = input;
  const indexLine = makeLabelIndex();
  const baseLines = baseItems.map(indexLine);
  const otherLines = otherItems.map(indexLine);
  const matchedByBase = new Map<number, MatchedPair>();
  const matchedOtherIndexes = new Set<number>();

  matchExactLabels(baseLines, otherLines, matchedByBase, matchedOtherIndexes);

  const remainingBase = baseLines.filter(line => !matchedByBase.has(line.index));
  const remainingOther = otherLines.filter(line => !matchedOtherIndexes.has(line.index));
  assignGreedyMatches({
    baseLines: remainingBase,
    otherLines: remainingOther,
    threshold,
    strategy: "designation_fuzzy",
    matchedByBase,
    matchedOtherIndexes,
  });

  assignGreedyMatches({
    baseLines: remainingBase.filter(line => !matchedByBase.has(line.index)).map(withPageToken),
    otherLines: remainingOther.filter(line => !matchedOtherIndexes.has(line.index)).map(withPageToken),
    threshold,
    strategy: "designation_plus_page_fuzzy",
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

    const delta = buildFieldDelta(baseLines[baseIndex], otherLines[matched.otherIndex]);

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
