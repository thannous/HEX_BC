import {
  createSuggestionRanker,
  type SuggestionRanker,
  type SuggestionMatchKind,
  type SuggestionScore,
} from "@/lib/estimates/suggestion-scoring";
import type { Database } from "@/types/database";
import { toNonEmptyString } from "@/lib/value-guards";

type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"];
type EstimateItemUpdate = Database["public"]["Tables"]["estimate_items"]["Update"];
type SuggestionRuleRow =
  Database["public"]["Tables"]["estimate_suggestion_rules"]["Row"];
type EstimateCategoryRow =
  Database["public"]["Tables"]["estimate_categories"]["Row"];

type BulkSuggestionField = "description" | "k_fo" | "k_mo" | "category_id";

type SuggestionTargetValues = Pick<
  EstimateItemRow,
  "description" | "k_fo" | "k_mo" | "category_id"
>;

type SuggestionUpdatePayload = Pick<
  EstimateItemUpdate,
  "description" | "k_fo" | "k_mo" | "category_id"
>;

type RankedSuggestion = SuggestionScore<SuggestionRuleRow>;

/**
 * Lot 2, sous-lot 2.6b (A15) : champ qui reçoit l'unité d'une règle. v1/v2 : `description` (historique, inchangé) ;
 * v3 : `unit_code`, proposé avec le texte de la règle sur une ligne qui n'en a pas ; l'appelant le résout dans le
 * référentiel (une unité inconnue y est refusée par son nom, sans écriture).
 */
export type BulkSuggestUnitTarget = "description" | "unit_code";

export type BulkSuggestPatch = SuggestionUpdatePayload & Pick<EstimateItemUpdate, "unit_code">;
type BulkSuggestPreviewField = BulkSuggestionField;

export type BulkSuggestPreviewChange = {
  field: BulkSuggestPreviewField;
  label: string;
  currentDisplay: string;
  proposedDisplay: string;
};

export type BulkSuggestPreviewItem = {
  itemId: string;
  itemTitle: string;
  ruleId: string;
  ruleName: string;
  score: number;
  patch: BulkSuggestPatch;
  changes: BulkSuggestPreviewChange[];
};

export type SuggestibleLine = {
  line: EstimateItemRow;
  rankedSuggestions: RankedSuggestion[];
};

export type BulkSuggestionDiffEntry = {
  field: BulkSuggestionField;
  currentValue: string | number | null;
  proposedValue: string | number | null;
};

export type BulkSuggestion = {
  lineId: string;
  line: EstimateItemRow;
  rule: SuggestionRuleRow;
  score: number;
  matchKind: SuggestionMatchKind;
  matchedKeyword: string;
  usageCount: number;
  current: SuggestionTargetValues;
  proposed: SuggestionTargetValues;
  updates: SuggestionUpdatePayload;
  diff: BulkSuggestionDiffEntry[];
};

export type BulkSuggestionsComputation = {
  scannedLineCount: number;
  suggestibleLineCount: number;
  suggestions: BulkSuggestion[];
};

type FindSuggestibleLinesInput = {
  items: EstimateItemRow[];
  rules: SuggestionRuleRow[];
  suggestionLimit?: number;
  unifiedKfo?: boolean;
  ranker?: SuggestionRanker<SuggestionRuleRow>;
};

type ComputeBulkSuggestionsInput = FindSuggestibleLinesInput & {
  lineIds?: string[];
};

const SUGGESTION_FIELDS: BulkSuggestionField[] = [
  "description",
  "k_fo",
  "k_mo",
  "category_id",
];

const PREVIEW_FIELD_LABELS: Record<BulkSuggestPreviewField, string> = {
  description: "Unité",
  category_id: "Catégorie",
  k_fo: "K FO",
  k_mo: "K MO",
};

const PREVIEW_FIELD_ORDER: BulkSuggestPreviewField[] = [
  "description",
  "category_id",
  "k_fo",
  "k_mo",
];
function resolveLookupLabel(
  value: unknown,
  map: Map<string, EstimateCategoryRow>
): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    return "-";
  }

  const item = map.get(value);
  if (!item) return value;
  return item.name;
}

function formatPreviewDisplayValue(
  field: BulkSuggestPreviewField,
  value: unknown,
  categoryById: Map<string, EstimateCategoryRow>
): string {
  switch (field) {
    case "description": {
      const text = toNonEmptyString((value as string | null | undefined) ?? null);
      return text ?? "-";
    }
    case "category_id":
      return resolveLookupLabel(value, categoryById);
    case "k_fo":
    case "k_mo":
      if (typeof value === "number" && Number.isFinite(value)) {
        return `${value}`;
      }
      return "-";
    default:
      return "-";
  }
}

function buildPreviewChanges(
  suggestion: BulkSuggestion,
  categoryById: Map<string, EstimateCategoryRow>,
  unifiedKfo: boolean,
): BulkSuggestPreviewChange[] {
  return PREVIEW_FIELD_ORDER
    .map((field) => {
      const diffEntry = suggestion.diff.find((entry) => entry.field === field);
      if (!diffEntry) return null;

      return {
        field,
        label: PREVIEW_FIELD_LABELS[field],
        currentDisplay: formatPreviewDisplayValue(
          field,
          diffEntry.currentValue,
          categoryById
        ),
        proposedDisplay: formatPreviewDisplayValue(
          field,
          diffEntry.proposedValue,
          categoryById
        ) + (unifiedKfo && field === "k_fo" ? " (manuel)" : ""),
      } satisfies BulkSuggestPreviewChange;
    })
    .filter((entry): entry is BulkSuggestPreviewChange => entry !== null);
}

/**
 * v3 : l'unité proposée va dans `unit_code`, jamais dans `description`, et seulement sur une ligne sans unité du
 * référentiel (une règle ne remplace pas une unité choisie, comme en v1/v2 où elle ne remplace pas `description`).
 * Les lignes éligibles restent celles de v1/v2 (2.6) ; une suggestion réduite à rien est écartée.
 */
function toUnitCodeSuggestion(
  suggestion: BulkSuggestion
): { patch: BulkSuggestPatch; diff: BulkSuggestionDiffEntry[] } | null {
  if (!("description" in suggestion.updates)) {
    return { patch: suggestion.updates, diff: suggestion.diff };
  }
  const { description, ...rest } = suggestion.updates;
  if (suggestion.line.unit_code) {
    const diff = suggestion.diff.filter((entry) => entry.field !== "description");
    return hasPatchValue(rest) && diff.length > 0 ? { patch: rest, diff } : null;
  }
  return { patch: { ...rest, unit_code: description ?? null }, diff: suggestion.diff };
}

export function buildBulkSuggestPreview(input: {
  items: EstimateItemRow[];
  suggestionRules: SuggestionRuleRow[];
  categories: EstimateCategoryRow[];
  limit?: number;
  unitTarget?: BulkSuggestUnitTarget;
  ranker?: SuggestionRanker<SuggestionRuleRow>;
}): BulkSuggestPreviewItem[] {
  const categoryById = new Map<string, EstimateCategoryRow>(
    input.categories.map((category) => [category.id, category])
  );
  const unitCodeTarget = input.unitTarget === "unit_code";

  const { suggestions } = computeBulkSuggestions({
    items: input.items,
    rules: input.suggestionRules,
    suggestionLimit: input.limit,
    unifiedKfo: unitCodeTarget,
    ranker: input.ranker,
  });

  return suggestions.flatMap((suggestion) => {
    const target = unitCodeTarget
      ? toUnitCodeSuggestion(suggestion)
      : { patch: suggestion.updates, diff: suggestion.diff };
    if (!target) return [];
    return [{
      itemId: suggestion.lineId,
      itemTitle: suggestion.line.title,
      ruleId: suggestion.rule.id,
      ruleName: suggestion.rule.name,
      score: suggestion.score,
      patch: target.patch,
      changes: buildPreviewChanges({ ...suggestion, diff: target.diff }, categoryById, unitCodeTarget),
    }];
  });
}

function isNeutralCoefficient(value: number | null | undefined) {
  if (value === null || value === undefined) return true;
  if (!Number.isFinite(value)) return true;
  return value === 1;
}

function isNeutralDescription(value: string | null | undefined) {
  return toNonEmptyString(value) === null;
}

function isNeutralCategoryId(value: string | null | undefined) {
  return toNonEmptyString(value) === null;
}

function hasDefaultSupplyCoefficient(line: EstimateItemRow, unifiedKfo?: boolean) {
  if (unifiedKfo) return line.k_fo_manual === false;
  return line.k_fo_manual === false ||
    (line.k_fo_manual !== true && isNeutralCoefficient(line.k_fo));
}

function isLineNeutralForSuggestion(line: EstimateItemRow, unifiedKfo?: boolean) {
  return (
    line.item_type === "line" &&
    (unifiedKfo || hasDefaultSupplyCoefficient(line)) &&
    isNeutralCoefficient(line.k_mo) &&
    isNeutralDescription(line.description) &&
    isNeutralCategoryId(line.category_id)
  );
}

export function resolveSuggestedKfo(
  rule: Pick<SuggestionRuleRow, "k_fo" | "apply_kfo_manually">,
  unifiedKfo: boolean,
  automaticLine = true,
): number | null {
  if (unifiedKfo && (!rule.apply_kfo_manually || !automaticLine)) return null;
  return typeof rule.k_fo === "number" && Number.isFinite(rule.k_fo) ? rule.k_fo : null;
}

function toRulePatch(rule: SuggestionRuleRow, unifiedKfo?: boolean): SuggestionUpdatePayload {
  const patch: SuggestionUpdatePayload = {};

  const unit = toNonEmptyString(rule.unit);
  if (unit) {
    patch.description = unit;
  }

  const categoryId = toNonEmptyString(rule.category_id);
  if (categoryId) {
    patch.category_id = categoryId;
  }

  const kfo = resolveSuggestedKfo(rule, Boolean(unifiedKfo));
  if (kfo !== null) {
    patch.k_fo = kfo;
  }

  if (typeof rule.k_mo === "number" && Number.isFinite(rule.k_mo)) {
    patch.k_mo = rule.k_mo;
  }

  return patch;
}

function hasPatchValue(patch: SuggestionUpdatePayload) {
  return SUGGESTION_FIELDS.some((field) => field in patch);
}

function toTargetValues(line: EstimateItemRow): SuggestionTargetValues {
  return {
    description: toNonEmptyString(line.description),
    k_fo: line.k_fo,
    k_mo: line.k_mo,
    category_id: toNonEmptyString(line.category_id),
  };
}

function buildApplicablePatchForLine(
  line: EstimateItemRow,
  suggestedPatch: SuggestionUpdatePayload,
  unifiedKfo?: boolean,
) {
  const patch: SuggestionUpdatePayload = {};

  if ("description" in suggestedPatch && isNeutralDescription(line.description) && !(unifiedKfo && line.unit_code)) {
    patch.description = toNonEmptyString(suggestedPatch.description ?? null);
  }

  if ("k_fo" in suggestedPatch && hasDefaultSupplyCoefficient(line, unifiedKfo)) {
    const value = suggestedPatch.k_fo;
    if (typeof value === "number" && Number.isFinite(value)) {
      patch.k_fo = value;
    }
  }

  if ("k_mo" in suggestedPatch && isNeutralCoefficient(line.k_mo)) {
    const value = suggestedPatch.k_mo;
    if (typeof value === "number" && Number.isFinite(value)) {
      patch.k_mo = value;
    }
  }

  if ("category_id" in suggestedPatch && isNeutralCategoryId(line.category_id)) {
    patch.category_id = toNonEmptyString(suggestedPatch.category_id ?? null);
  }

  return patch;
}

function applyPatchToValues(
  current: SuggestionTargetValues,
  patch: SuggestionUpdatePayload
): SuggestionTargetValues {
  return {
    description:
      "description" in patch
        ? toNonEmptyString(patch.description ?? null)
        : current.description,
    k_fo: "k_fo" in patch ? patch.k_fo ?? null : current.k_fo,
    k_mo: "k_mo" in patch ? patch.k_mo ?? null : current.k_mo,
    category_id:
      "category_id" in patch
        ? toNonEmptyString(patch.category_id ?? null)
        : current.category_id,
  };
}

function buildDiff(
  current: SuggestionTargetValues,
  proposed: SuggestionTargetValues,
  applyManualKfo: boolean,
): BulkSuggestionDiffEntry[] {
  return SUGGESTION_FIELDS.reduce<BulkSuggestionDiffEntry[]>((acc, field) => {
    if (current[field] === proposed[field] && !(applyManualKfo && field === "k_fo")) {
      return acc;
    }

    acc.push({
      field,
      currentValue: current[field],
      proposedValue: proposed[field],
    });
    return acc;
  }, []);
}

function getRulePatch(
  rule: SuggestionRuleRow,
  unifiedKfo: boolean | undefined,
  cache: Map<string, SuggestionUpdatePayload>
): SuggestionUpdatePayload {
  const cached = cache.get(rule.id);
  if (cached) return cached;
  const patch = toRulePatch(rule, unifiedKfo);
  cache.set(rule.id, patch);
  return patch;
}

/** Keep the bulk eligibility filter before ranking: a rule with no patch
 * must never take one of the five slots away from an applicable rule. */
export function createBulkSuggestionRanker(rules: SuggestionRuleRow[], unifiedKfo?: boolean) {
  return createSuggestionRanker(rules.filter((rule) => hasPatchValue(toRulePatch(rule, unifiedKfo))));
}

export function findSuggestibleLines(input: FindSuggestibleLinesInput): SuggestibleLine[] {
  const rank = input.ranker ?? createBulkSuggestionRanker(input.rules, input.unifiedKfo);
  const suggestionLimit = input.suggestionLimit ?? 5;
  const rulePatchCache = new Map<string, SuggestionUpdatePayload>();

  const result: SuggestibleLine[] = [];
  for (let index = 0; index < input.items.length; index += 1) {
    const item = input.items[index]!;
    if (!isLineNeutralForSuggestion(item, input.unifiedKfo)) continue;

    const current = toTargetValues(item);
    const rankedCandidates = rank(item.title, input.rules.length);
    const rankedSuggestions: RankedSuggestion[] = [];
    if (suggestionLimit > 0) {
      for (let candidateIndex = 0; candidateIndex < rankedCandidates.length; candidateIndex += 1) {
        const entry = rankedCandidates[candidateIndex]!;
        const patch = buildApplicablePatchForLine(
          item,
          getRulePatch(entry.rule, input.unifiedKfo, rulePatchCache),
          input.unifiedKfo
        );
        if (
          hasPatchValue(patch) &&
          buildDiff(
            current,
            applyPatchToValues(current, patch),
            Boolean(input.unifiedKfo && "k_fo" in patch)
          ).length > 0
        ) {
          rankedSuggestions.push(entry);
          if (rankedSuggestions.length >= suggestionLimit) break;
        }
      }
    }

    if (rankedSuggestions.length === 0) continue;

    result.push({
      line: item,
      rankedSuggestions,
    });
  }
  return result;
}

export function computeBulkSuggestions(
  input: ComputeBulkSuggestionsInput
): BulkSuggestionsComputation {
  const lineFilter =
    input.lineIds && input.lineIds.length > 0 ? new Set(input.lineIds) : null;
  const targetItems = lineFilter
    ? input.items.filter((item) => lineFilter.has(item.id))
    : input.items;
  const suggestibleLines = findSuggestibleLines({
    ...input,
    items: targetItems,
  });
  const rulePatchCache = new Map<string, SuggestionUpdatePayload>();

  const suggestions: BulkSuggestion[] = [];
  for (let index = 0; index < suggestibleLines.length; index += 1) {
    const entry = suggestibleLines[index]!;
    const best = entry.rankedSuggestions[0];
    if (!best) continue;

    const updates = buildApplicablePatchForLine(
      entry.line,
      getRulePatch(best.rule, input.unifiedKfo, rulePatchCache),
      input.unifiedKfo
    );
    if (!hasPatchValue(updates)) continue;

    const current = toTargetValues(entry.line);
    const proposed = applyPatchToValues(current, updates);
    const diff = buildDiff(current, proposed, Boolean(input.unifiedKfo && "k_fo" in updates));

    if (diff.length === 0) continue;

    suggestions.push({
      lineId: entry.line.id,
      line: entry.line,
      rule: best.rule,
      score: best.score,
      matchKind: best.matchKind,
      matchedKeyword: best.matchedKeyword,
      usageCount: best.usageCount,
      current,
      proposed,
      updates,
      diff,
    });
  }

  let scannedLineCount = 0;
  for (let index = 0; index < input.items.length; index += 1) {
    if (input.items[index]!.item_type === "line") scannedLineCount += 1;
  }

  return {
    scannedLineCount,
    suggestibleLineCount: suggestions.length,
    suggestions,
  };
}
