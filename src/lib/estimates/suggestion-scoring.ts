import { levenshteinDistance, normalizeCompareText } from "@/lib/text/fuzzy-compare";

type SuggestionRuleForScoring = {
  id: string;
  name?: string;
  match_type?: string;
  match_value: string;
  is_active: boolean;
  position?: number | null;
  learning_boost?: number | string | null;
} & Record<string, unknown>;

export type SuggestionMatchKind = "exact" | "partial" | "fuzzy";
export type SuggestionScoringRule = SuggestionRuleForScoring;

export type SuggestionScore<TRule extends SuggestionRuleForScoring> = {
  rule: TRule;
  score: number;
  matchKind: SuggestionMatchKind;
  matchedKeyword: string;
  similarity: number;
  usageCount: number;
  learningBoost: number;
};

const EXACT_BASE_SCORE = 100;
const PARTIAL_BASE_SCORE = 72;
const FUZZY_BASE_SCORE = 46;
const MIN_FUZZY_SIMILARITY = 0.65;
const MAX_FREQUENCY_BONUS = 15;

type PreparedKeyword = {
  value: string;
  mask: number;
  tokens: string[];
  tokenMasks: number[];
  tokenSet: Set<string>;
};

type PreparedRule<TRule extends SuggestionRuleForScoring> = {
  rule: TRule;
  keywords: PreparedKeyword[];
  usageCount: number;
  learningBoost: number;
  frequencyBonus: number;
  lastUsedAt: number | null;
  recencyBonus: number;
  totalBonus: number;
};

function charBitmask(text: string): number {
  let mask = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 97 && code <= 122) {
      mask |= 1 << (code - 97);
    } else if (code >= 48 && code <= 57) {
      mask |= 1 << (26 + ((code - 48) % 6));
    }
  }
  return mask;
}

function popcount32(value: number): number {
  let v = (value - ((value >>> 1) & 0x55555555)) | 0;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function singularizeWord(value: string) {
  if (value.length <= 3) return value;
  if (value.endsWith("ies") && value.length > 4) {
    return `${value.slice(0, -3)}y`;
  }
  if (value.endsWith("x")) {
    return value.slice(0, -1);
  }
  if (value.endsWith("s") && !value.endsWith("ss")) {
    return value.slice(0, -1);
  }
  return value;
}

function normalizeWord(value: string) {
  const normalized = normalizeCompareText(value);
  if (!normalized) return "";
  return normalized
    .split(" ")
    .map((token) => singularizeWord(token))
    .join(" ")
    .trim();
}

function prepareKeywords(matchValue: string): PreparedKeyword[] {
  const result: PreparedKeyword[] = [];
  for (const part of matchValue.split(",")) {
    const value = normalizeWord(part);
    if (value.length === 0) continue;
    const tokens = value.split(" ").filter(Boolean);
    const tokenMasks = tokens.map(charBitmask);
    result.push({
      value,
      mask: charBitmask(value),
      tokens,
      tokenMasks,
      tokenSet: new Set(tokens),
    });
  }
  return result;
}

function similarityRatioWithMasks(
  left: string,
  leftMask: number,
  right: string,
  rightMask: number,
  minimum = 0
): number {
  const maxLength = left.length >= right.length ? left.length : right.length;
  if (maxLength === 0) return 1;
  // Length difference and distinct-character bitmask difference are exact lower
  // bounds on edit distance; reject impossible pairs before running DP.
  const maxAllowedDistance = Math.floor((1 - minimum) * maxLength + 1e-9);
  const lengthDiff =
    left.length >= right.length ? left.length - right.length : right.length - left.length;
  if (lengthDiff > maxAllowedDistance) return 0;
  if (popcount32(leftMask & ~rightMask) > maxAllowedDistance) return 0;
  if (popcount32(rightMask & ~leftMask) > maxAllowedDistance) return 0;
  const distance = levenshteinDistance(left, right, maxAllowedDistance);
  if (distance > maxAllowedDistance) return 0;
  const similarity = 1 - distance / maxLength;
  return similarity >= minimum ? similarity : 0;
}

function parseUsageCount(rule: Record<string, unknown>) {
  const value = rule.usage_count;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return 0;
}

function parseLearningBoost(rule: Record<string, unknown>) {
  const value = rule.learning_boost ?? rule.learningBoost;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, value);
  }
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) {
      return Math.max(0, parsed);
    }
  }
  return 0;
}

function parseLastUsedAt(rule: Record<string, unknown>) {
  const value = rule.last_used_at;
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function computeFrequencyBonus(usageCount: number) {
  if (usageCount <= 0) return 0;
  return Math.min(MAX_FREQUENCY_BONUS, Math.log10(usageCount + 1) * 8);
}

function computeRecencyBonus(timestamp: number | null, now: number) {
  if (!timestamp) return 0;
  const ageInDays = Math.floor((now - timestamp) / 86_400_000);
  if (ageInDays <= 7) return 3;
  if (ageInDays <= 30) return 1.5;
  return 0;
}

function resolveKeywordMatch(
  title: string,
  titleMask: number,
  titleTokens: readonly string[],
  titleTokenMasks: readonly number[],
  titleTokenSet: ReadonlySet<string>,
  keyword: PreparedKeyword,
  allowFuzzy: boolean
) {
  const kw = keyword.value;
  if (!title || !kw) return null;
  if (title === kw) {
    return {
      matchKind: "exact" as const,
      score: EXACT_BASE_SCORE,
      similarity: 1,
    };
  }

  if (title.includes(kw)) {
    return {
      matchKind: "partial" as const,
      score: PARTIAL_BASE_SCORE,
      similarity: 0.85,
    };
  }

  if (titleTokenSet.has(kw) || keyword.tokenSet.has(title)) {
    return {
      matchKind: "partial" as const,
      score: PARTIAL_BASE_SCORE,
      similarity: 0.85,
    };
  }

  if (!allowFuzzy) return null;

  let bestSimilarity = similarityRatioWithMasks(
    title,
    titleMask,
    kw,
    keyword.mask,
    MIN_FUZZY_SIMILARITY
  );
  for (let i = 0; i < titleTokens.length; i += 1) {
    const threshold = bestSimilarity > MIN_FUZZY_SIMILARITY ? bestSimilarity : MIN_FUZZY_SIMILARITY;
    const ratio = similarityRatioWithMasks(
      titleTokens[i]!,
      titleTokenMasks[i]!,
      kw,
      keyword.mask,
      threshold
    );
    if (ratio > bestSimilarity) bestSimilarity = ratio;
  }
  const kwTokens = keyword.tokens;
  const kwTokenMasks = keyword.tokenMasks;
  for (let i = 0; i < kwTokens.length; i += 1) {
    const threshold = bestSimilarity > MIN_FUZZY_SIMILARITY ? bestSimilarity : MIN_FUZZY_SIMILARITY;
    const ratio = similarityRatioWithMasks(
      title,
      titleMask,
      kwTokens[i]!,
      kwTokenMasks[i]!,
      threshold
    );
    if (ratio > bestSimilarity) bestSimilarity = ratio;
  }

  if (bestSimilarity < MIN_FUZZY_SIMILARITY) return null;
  return {
    matchKind: "fuzzy" as const,
    score: FUZZY_BASE_SCORE + bestSimilarity * 20,
    similarity: bestSimilarity,
  };
}

function scorePreparedRule<TRule extends SuggestionRuleForScoring>(
  normalizedTitle: string,
  titleMask: number,
  titleTokens: readonly string[],
  titleTokenMasks: readonly number[],
  titleTokenSet: ReadonlySet<string>,
  prepared: PreparedRule<TRule>
): SuggestionScore<TRule> | null {
  if (!normalizedTitle || prepared.keywords.length === 0) return null;

  let bestMatch:
    | {
        score: number;
        matchKind: SuggestionMatchKind;
        keyword: string;
        similarity: number;
      }
    | null = null;

  for (let i = 0; i < prepared.keywords.length; i += 1) {
    const keyword = prepared.keywords[i]!;
    // Fuzzy max score is 66 < PARTIAL_BASE_SCORE (72), so skip fuzzy once a partial match exists.
    const allowFuzzy = bestMatch === null || bestMatch.score < PARTIAL_BASE_SCORE;
    const match = resolveKeywordMatch(
      normalizedTitle,
      titleMask,
      titleTokens,
      titleTokenMasks,
      titleTokenSet,
      keyword,
      allowFuzzy
    );
    if (!match) continue;

    if (!bestMatch || match.score > bestMatch.score) {
      bestMatch = {
        score: match.score,
        matchKind: match.matchKind,
        keyword: keyword.value,
        similarity: match.similarity,
      };
      if (match.matchKind === "exact") break;
    }
  }

  if (!bestMatch) return null;

  const score = bestMatch.score + prepared.totalBonus;

  return {
    rule: prepared.rule,
    score: Number(score.toFixed(3)),
    matchKind: bestMatch.matchKind,
    matchedKeyword: bestMatch.keyword,
    similarity: bestMatch.similarity,
    usageCount: prepared.usageCount,
    learningBoost: prepared.learningBoost,
  };
}

export function rankSuggestions<TRule extends SuggestionRuleForScoring>(input: {
  title: string;
  rules: TRule[];
  limit?: number;
}) {
  return createSuggestionRanker(input.rules)(input.title, input.limit);
}

export type SuggestionRanker<TRule extends SuggestionRuleForScoring> = (
  title: string,
  limit?: number
) => SuggestionScore<TRule>[];

/** One editor rule snapshot: normalize keywords once and reuse ranks on
 * unrelated line edits. Bound the cache to a full large estimate, and expire
 * it at the exact next recency-bonus boundary rather than freezing scores. */
export function createSuggestionRanker<TRule extends SuggestionRuleForScoring>(
  rules: TRule[]
): SuggestionRanker<TRule> {
  const prepared: PreparedRule<TRule>[] = [];
  for (const rule of rules) {
    if (!rule.is_active || (rule.match_type ?? "keyword") !== "keyword") continue;
    const keywords = prepareKeywords(rule.match_value);
    if (keywords.length === 0) continue;
    const ruleRecord = rule as Record<string, unknown>;
    const usageCount = parseUsageCount(ruleRecord);
    const learningBoost = parseLearningBoost(ruleRecord);
    const frequencyBonus = computeFrequencyBonus(usageCount);
    const lastUsedAt = parseLastUsedAt(ruleRecord);
    prepared.push({
      rule,
      keywords,
      usageCount,
      learningBoost,
      frequencyBonus,
      lastUsedAt,
      recencyBonus: 0,
      totalBonus: frequencyBonus + learningBoost,
    });
  }

  const cache = new Map<string, SuggestionScore<TRule>[]>();
  let expiresAt = 0;

  return (title, limit = 5) => {
    if (limit <= 0) return [];
    const now = Date.now();
    if (now >= expiresAt) {
      cache.clear();
      expiresAt = Infinity;
      for (let i = 0; i < prepared.length; i += 1) {
        const entry = prepared[i]!;
        entry.recencyBonus = computeRecencyBonus(entry.lastUsedAt, now);
        entry.totalBonus = entry.frequencyBonus + entry.recencyBonus + entry.learningBoost;
        const lastUsed = entry.lastUsedAt;
        if (!lastUsed) continue;
        const b8 = lastUsed + 8 * 86_400_000;
        if (b8 > now && b8 < expiresAt) expiresAt = b8;
        const b31 = lastUsed + 31 * 86_400_000;
        if (b31 > now && b31 < expiresAt) expiresAt = b31;
      }
    }
    const key = `${limit}:${title}`;
    const cached = cache.get(key);
    if (cached) return cached.slice();

    const normalizedTitle = normalizeWord(title);
    if (!normalizedTitle) {
      if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
      cache.set(key, []);
      return [];
    }

    const titleMask = charBitmask(normalizedTitle);
    const titleTokens = normalizedTitle.split(" ").filter(Boolean);
    const titleTokenMasks = titleTokens.map(charBitmask);
    const titleTokenSet = new Set(titleTokens);

    const matched: SuggestionScore<TRule>[] = [];
    for (let i = 0; i < prepared.length; i += 1) {
      const scored = scorePreparedRule(
        normalizedTitle,
        titleMask,
        titleTokens,
        titleTokenMasks,
        titleTokenSet,
        prepared[i]!
      );
      if (scored !== null) matched.push(scored);
    }

    matched.sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;

      if (left.usageCount === 0 && right.usageCount > 0) return 1;
      if (right.usageCount === 0 && left.usageCount > 0) return -1;
      if (right.usageCount !== left.usageCount) {
        return right.usageCount - left.usageCount;
      }

      const leftPosition = Number((left.rule.position ?? 0) || 0);
      const rightPosition = Number((right.rule.position ?? 0) || 0);
      if (leftPosition !== rightPosition) return leftPosition - rightPosition;

      return (left.rule.name ?? "").localeCompare(right.rule.name ?? "");
    });

    const result = matched.length > limit ? matched.slice(0, limit) : matched;
    if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
    cache.set(key, result);
    return result.slice();
  };
}
