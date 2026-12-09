import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type EstimateCategory = Database["public"]["Tables"]["estimate_categories"]["Row"];

export const ESTIMATE_OUTLIER_FLAG_KEYS = [
  "price_outlier",
  "quantity_outlier",
] as const;

export type EstimateOutlierFlagKey = (typeof ESTIMATE_OUTLIER_FLAG_KEYS)[number];

export type EstimateOutlierMethod = "iqr" | "zscore";

export type EstimateOutlierDetectionConfig = {
  method: EstimateOutlierMethod;
  threshold: number;
  groupByCategory: boolean;
};

export type EstimateOutlierFlagsByItemId = Record<
  string,
  EstimateOutlierFlagKey[]
>;

const DEFAULT_THRESHOLD_BY_METHOD: Record<EstimateOutlierMethod, number> = {
  iqr: 1.5,
  zscore: 3,
};

/** Under this many values, a sample says nothing: no value of it is atypical. */
const MINIMUM_SAMPLE_BY_METHOD: Record<EstimateOutlierMethod, number> = {
  iqr: 4,
  zscore: 3,
};

function parseOutlierMethod(
  value: string | undefined | null
): EstimateOutlierMethod | null {
  if (value === "iqr" || value === "zscore") return value;
  return null;
}

function parsePositiveNumber(value: string | undefined | null): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

const DEFAULT_METHOD_FROM_ENV =
  parseOutlierMethod(process.env.NEXT_PUBLIC_ESTIMATE_OUTLIER_METHOD) ?? "iqr";
const DEFAULT_THRESHOLD_FROM_ENV =
  parsePositiveNumber(process.env.NEXT_PUBLIC_ESTIMATE_OUTLIER_THRESHOLD) ??
  parsePositiveNumber(
    DEFAULT_METHOD_FROM_ENV === "iqr"
      ? process.env.NEXT_PUBLIC_ESTIMATE_OUTLIER_IQR_FACTOR
      : process.env.NEXT_PUBLIC_ESTIMATE_OUTLIER_ZSCORE_THRESHOLD
  );
const DEFAULT_GROUP_BY_CATEGORY_FROM_ENV =
  process.env.NEXT_PUBLIC_ESTIMATE_OUTLIER_GROUP_BY_CATEGORY === "false"
    ? false
    : true;

export const DEFAULT_ESTIMATE_OUTLIER_CONFIG: EstimateOutlierDetectionConfig = {
  method: DEFAULT_METHOD_FROM_ENV,
  threshold:
    DEFAULT_THRESHOLD_FROM_ENV ??
    DEFAULT_THRESHOLD_BY_METHOD[DEFAULT_METHOD_FROM_ENV],
  groupByCategory: DEFAULT_GROUP_BY_CATEGORY_FROM_ENV,
};

function toPositiveFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return null;
  return value;
}

function quantile(sortedValues: number[], q: number) {
  if (sortedValues.length === 0) return null;
  if (sortedValues.length === 1) return sortedValues[0];

  const clampedQ = Math.min(Math.max(q, 0), 1);
  const index = (sortedValues.length - 1) * clampedQ;
  const lowerIndex = Math.floor(index);
  const upperIndex = Math.ceil(index);
  const lower = sortedValues[lowerIndex] ?? sortedValues[0];
  const upper = sortedValues[upperIndex] ?? sortedValues[sortedValues.length - 1];

  if (lowerIndex === upperIndex) {
    return lower;
  }

  const ratio = index - lowerIndex;
  return lower + (upper - lower) * ratio;
}

function normalizeConfig(
  config?: Partial<EstimateOutlierDetectionConfig>
): EstimateOutlierDetectionConfig {
  const method: EstimateOutlierMethod =
    config?.method === "zscore" ? "zscore" : "iqr";

  const fallbackThreshold = DEFAULT_THRESHOLD_BY_METHOD[method];
  const threshold =
    typeof config?.threshold === "number" &&
    Number.isFinite(config.threshold) &&
    config.threshold > 0
      ? config.threshold
      : fallbackThreshold;

  return {
    method,
    threshold,
    groupByCategory: config?.groupByCategory ?? DEFAULT_ESTIMATE_OUTLIER_CONFIG.groupByCategory,
  };
}

// Bounds are computed once per sample: a group of n lines costs one sort, not n.
function buildIqrOutlierTest(values: number[], factor: number, awayFromQuartiles: boolean) {
  if (values.length < MINIMUM_SAMPLE_BY_METHOD.iqr) return () => false;

  const sorted = [...values].sort((left, right) => left - right);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);

  if (q1 === null || q3 === null) return () => false;

  const iqr = q3 - q1;
  const lowerFence = q1 - factor * iqr;
  const upperFence = q3 + factor * iqr;
  if (!awayFromQuartiles) return (value: number) => value < lowerFence || value > upperFence;

  // Where most lines share a value, the fences close on it and flag every other one (« 2 » among « 1 »). The value
  // must also stand away from the quartile itself by the factor: over (1 + factor) times the upper one, or under the
  // lower one divided by as much. Samples hold positive values only.
  const ratio = 1 + factor;
  const lowerBound = Math.min(lowerFence, q1 / ratio);
  const upperBound = Math.max(upperFence, q3 * ratio);

  return (value: number) => value < lowerBound || value > upperBound;
}

function buildZScoreOutlierTest(values: number[], threshold: number) {
  if (values.length < MINIMUM_SAMPLE_BY_METHOD.zscore) return () => false;

  const mean = values.reduce((sum, current) => sum + current, 0) / values.length;
  const variance =
    values.reduce((sum, current) => {
      const delta = current - mean;
      return sum + delta * delta;
    }, 0) / values.length;

  if (variance <= 0) return () => false;

  const stdDeviation = Math.sqrt(variance);
  if (!Number.isFinite(stdDeviation) || stdDeviation === 0) return () => false;

  return (value: number) => Math.abs((value - mean) / stdDeviation) > threshold;
}

function buildOutlierTest(values: number[], config: EstimateOutlierDetectionConfig, sample: "price" | "quantity") {
  return config.method === "iqr"
    ? buildIqrOutlierTest(values, config.threshold, sample === "quantity")
    : buildZScoreOutlierTest(values, config.threshold);
}

function buildLineGroups(
  items: EstimateItem[],
  shouldGroupByCategory: boolean,
  hasCategories: boolean
) {
  const groups = new Map<string, EstimateItem[]>();
  const useCategoryGrouping = shouldGroupByCategory && hasCategories;

  items.forEach((item) => {
    if (item.item_type !== "line") return;

    const key = useCategoryGrouping
      ? (item.category_id ?? "__uncategorized__")
      : "__all__";

    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  });

  return groups;
}

type QuantityEntry = { itemId: string; value: number };

/**
 * The unit a line's quantity is counted in: its code, else the unit an engine 1 line writes in its description
 * (« m.l. », « Pce »), else none. Lines without a known unit compare among themselves.
 */
function quantityUnitKey(item: EstimateItem) {
  return item.unit_code ?? normalizeMeasurementUnit(item.description).unitCode ?? "";
}

/** A quantity is a measure in its unit: 25 ml of pipe says nothing about 1 ens of equipment. */
function collectQuantitiesByUnit(items: EstimateItem[]) {
  const quantitiesByUnit = new Map<string, QuantityEntry[]>();
  items.forEach((item) => {
    if (item.item_type !== "line") return;
    const value = toPositiveFiniteNumber(item.quantity);
    if (value === null) return;
    const unit = quantityUnitKey(item);
    const entries = quantitiesByUnit.get(unit) ?? [];
    entries.push({ itemId: item.id, value });
    quantitiesByUnit.set(unit, entries);
  });
  return quantitiesByUnit;
}

function appendFlag(
  result: EstimateOutlierFlagsByItemId,
  itemId: string,
  flag: EstimateOutlierFlagKey
) {
  const current = result[itemId] ?? [];
  if (current.includes(flag)) return;

  result[itemId] = [...current, flag];
}

export function detectEstimateOutliers(input: {
  items: EstimateItem[];
  categories?: EstimateCategory[];
  config?: Partial<EstimateOutlierDetectionConfig>;
}): EstimateOutlierFlagsByItemId {
  const config = normalizeConfig(input.config);
  const groups = buildLineGroups(
    input.items,
    config.groupByCategory,
    (input.categories?.length ?? 0) > 0
  );

  const flagsByItemId: EstimateOutlierFlagsByItemId = {};
  // A category may hold too few lines of a unit to compare them: they then compare with that unit's lines in the whole
  // version, so that splitting by unit never leaves a quantity unchecked that the version can check.
  const versionQuantitiesByUnit = collectQuantitiesByUnit(input.items);
  const minimumSample = MINIMUM_SAMPLE_BY_METHOD[config.method];

  groups.forEach((groupItems) => {
    const unitPriceValues = groupItems
      .map((item) => ({
        itemId: item.id,
        value: toPositiveFiniteNumber(item.unit_price_ht_cents),
      }))
      .filter(
        (
          entry
        ): entry is {
          itemId: string;
          value: number;
        } => entry.value !== null
      );

    const isPriceOutlier = buildOutlierTest(
      unitPriceValues.map((entry) => entry.value),
      config,
      "price"
    );

    unitPriceValues.forEach((entry) => {
      if (!isPriceOutlier(entry.value)) return;
      appendFlag(flagsByItemId, entry.itemId, "price_outlier");
    });

    collectQuantitiesByUnit(groupItems).forEach((quantityValues, unit) => {
      const sample =
        quantityValues.length >= minimumSample
          ? quantityValues
          : versionQuantitiesByUnit.get(unit) ?? quantityValues;
      const isQuantityOutlier = buildOutlierTest(
        sample.map((entry) => entry.value),
        config,
        "quantity"
      );
      quantityValues.forEach((entry) => {
        if (!isQuantityOutlier(entry.value)) return;
        appendFlag(flagsByItemId, entry.itemId, "quantity_outlier");
      });
    });
  });

  return flagsByItemId;
}
