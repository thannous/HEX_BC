import { sortByPositionThenId } from "@/lib/estimates/numbering";
import type { Database } from "@/types/database";
import { toNonEmptyString } from "@/lib/value-guards";

type EstimateVersionRow =
  Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateItemRow =
  Database["public"]["Tables"]["estimate_items"]["Row"];
type LaborRoleRow =
  Database["public"]["Tables"]["labor_roles"]["Row"];
type EstimateCategoryRow =
  Database["public"]["Tables"]["estimate_categories"]["Row"];
type SupplyTypeRow =
  Database["public"]["Tables"]["supply_types"]["Row"];
type MarginTierRow =
  Database["public"]["Tables"]["margin_tiers"]["Row"];

type DiffEntityType = "section" | "line";
type DiffChangeType = "added" | "removed" | "modified";
type DiffFieldKind = "text" | "number" | "money" | "percent" | "reference";
type DiffReferenceDomain = "labor_role" | "category" | "supply_type";

type DiffFieldDefinition = {
  key: keyof EstimateItemRow;
  label: string;
  kind: DiffFieldKind;
  referenceDomain?: DiffReferenceDomain;
};

type ComparableValue = string | number | null;

type IndexedDiffItem = {
  item: EstimateItemRow;
  entityType: DiffEntityType;
  title: string;
  order: number;
  comparableValues: ComparableValue[];
  fingerprint: string;
};

type DiffTree = Map<string, IndexedDiffItem[]>;

type AlignedSiblingPair = {
  previousNode: IndexedDiffItem | null;
  currentNode: IndexedDiffItem | null;
  fieldChanges: EstimateDiffFieldChange[];
};

type ReferenceLookups = Record<DiffReferenceDomain, Map<string, string>>;

type AlignSliceInput = {
  previousSiblings: IndexedDiffItem[];
  prevStart: number;
  prevEnd: number;
  currentSiblings: IndexedDiffItem[];
  currStart: number;
  currEnd: number;
  lookups: ReferenceLookups;
  out: AlignedSiblingPair[];
};

const ROOT_PARENT_KEY = "__root__";
const INSERT_OR_REMOVE_COST = 12;
const DIRECT_DP_CELL_LIMIT = 4_096;
const BANDED_DP_CELL_THRESHOLD = 250_000;
const MIN_DP_BAND_RADIUS = 64;
const CHOICE_MATCH = 0;
const CHOICE_REMOVE = 1;
const CHOICE_ADD = 2;

const SECTION_FIELD_DEFINITIONS: readonly DiffFieldDefinition[] = [
  {
    key: "title",
    label: "Titre",
    kind: "text",
  },
  {
    key: "description",
    label: "Description",
    kind: "text",
  },
];

const LINE_FIELD_DEFINITIONS: readonly DiffFieldDefinition[] = [
  {
    key: "title",
    label: "Désignation",
    kind: "text",
  },
  {
    key: "description",
    label: "Description",
    kind: "text",
  },
  {
    key: "quantity",
    label: "Quantité",
    kind: "number",
  },
  {
    key: "unit_code",
    label: "Unité",
    kind: "text",
  },
  {
    key: "unit_price_ht_cents",
    label: "Coût unitaire FO",
    kind: "money",
  },
  {
    key: "k_fo",
    label: "K FO",
    kind: "number",
  },
  {
    key: "h_mo",
    label: "H MO",
    kind: "number",
  },
  {
    key: "h_mo_majoration",
    label: "Majoration MO",
    kind: "number",
  },
  {
    key: "k_mo",
    label: "K MO",
    kind: "number",
  },
  {
    key: "h_mo_atelier",
    label: "H MO atelier",
    kind: "number",
  },
  {
    key: "k_mo_atelier",
    label: "K MO atelier",
    kind: "number",
  },
  {
    key: "h_mo_chantier",
    label: "H MO chantier",
    kind: "number",
  },
  {
    key: "k_mo_chantier",
    label: "K MO chantier",
    kind: "number",
  },
  {
    key: "labor_role_id",
    label: "Rôle MO",
    kind: "reference",
    referenceDomain: "labor_role",
  },
  {
    key: "labor_role_atelier_id",
    label: "Rôle atelier",
    kind: "reference",
    referenceDomain: "labor_role",
  },
  {
    key: "labor_role_chantier_id",
    label: "Rôle chantier",
    kind: "reference",
    referenceDomain: "labor_role",
  },
  {
    key: "category_id",
    label: "Catégorie",
    kind: "reference",
    referenceDomain: "category",
  },
  {
    key: "supply_type_id",
    label: "Famille FO",
    kind: "reference",
    referenceDomain: "supply_type",
  },
  {
    key: "tax_rate_bp",
    label: "TVA",
    kind: "percent",
  },
  {
    key: "pu_ht_cents",
    label: "PU de vente HT",
    kind: "money",
  },
  {
    key: "imposed_pu_ht_cents",
    label: "PU imposé HT",
    kind: "money",
  },
  {
    key: "line_total_ht_cents",
    label: "Total HT",
    kind: "money",
  },
  {
    key: "line_tax_cents",
    label: "Total TVA",
    kind: "money",
  },
  {
    key: "line_total_ttc_cents",
    label: "Total TTC",
    kind: "money",
  },
];

export type EstimateDiffMode = "inline" | "side-by-side";

export type EstimateVersionDetailsForDiff = {
  version: EstimateVersionRow;
  items: EstimateItemRow[];
  labor_roles: LaborRoleRow[];
  categories: EstimateCategoryRow[];
  supply_types: SupplyTypeRow[];
  margin_tiers: MarginTierRow[];
};

export type EstimateDiffFieldChange = {
  field: string;
  label: string;
  kind: DiffFieldKind;
  beforeValue: string | number | null;
  afterValue: string | number | null;
};

export type EstimateDiffEntry = {
  key: string;
  entityType: DiffEntityType;
  changeType: DiffChangeType;
  sectionPath: string[];
  title: string;
  beforeItem: EstimateItemRow | null;
  afterItem: EstimateItemRow | null;
  fieldChanges: EstimateDiffFieldChange[];
  sortOrder: number;
};

export type EstimateDiffComputedTotals = {
  totalHtCents: number;
  totalTtcCents: number;
};

export type EstimateDiffSummary = {
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  deltaHtCents: number;
  deltaTtcCents: number;
  previousTotals: EstimateDiffComputedTotals;
  currentTotals: EstimateDiffComputedTotals;
};

export type EstimateDiffResult = {
  entries: EstimateDiffEntry[];
  summary: EstimateDiffSummary;
};
export function normalizeNumberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return Object.is(parsed, -0) ? 0 : parsed;
    }
  }
  return null;
}

function normalizeComparableValue(
  value: unknown,
  kind: DiffFieldKind
): ComparableValue {
  if (kind === "text" || kind === "reference") {
    return toNonEmptyString(value);
  }
  return normalizeNumberValue(value);
}

function nameById(rows: ReadonlyArray<{ id: string; name: string }>) {
  return new Map(rows.map((row) => [row.id, toNonEmptyString(row.name) ?? row.id]));
}

function buildReferenceLookups(
  previous: EstimateVersionDetailsForDiff,
  current: EstimateVersionDetailsForDiff
): ReferenceLookups {
  return {
    labor_role: nameById([...previous.labor_roles, ...current.labor_roles]),
    category: nameById([...previous.categories, ...current.categories]),
    supply_type: nameById([...previous.supply_types, ...current.supply_types]),
  };
}

function resolveReferenceLabel(
  value: ComparableValue,
  definition: DiffFieldDefinition,
  lookups: ReferenceLookups
): ComparableValue {
  if (typeof value !== "string" || !definition.referenceDomain) return value;
  return lookups[definition.referenceDomain].get(value) ?? value;
}

function buildComparableValues(
  item: EstimateItemRow,
  entityType: DiffEntityType
): { comparableValues: ComparableValue[]; fingerprint: string } {
  const fieldDefinitions =
    entityType === "section" ? SECTION_FIELD_DEFINITIONS : LINE_FIELD_DEFINITIONS;
  const comparableValues = new Array<ComparableValue>(fieldDefinitions.length);
  let fingerprint = entityType === "section" ? "S|" : "L|";

  for (let index = 0; index < fieldDefinitions.length; index += 1) {
    const definition = fieldDefinitions[index]!;
    const comparable = normalizeComparableValue(item[definition.key], definition.kind);
    comparableValues[index] = comparable;
    if (comparable === null) {
      fingerprint += "-|";
    } else if (typeof comparable === "number") {
      fingerprint += `n${comparable}|`;
    } else {
      fingerprint += `s${comparable.length}:${comparable}|`;
    }
  }

  return { comparableValues, fingerprint };
}

function countFieldDifferences(
  previousNode: IndexedDiffItem,
  currentNode: IndexedDiffItem,
  maxExclusive: number
): number {
  if (previousNode.fingerprint === currentNode.fingerprint) return 0;
  const left = previousNode.comparableValues;
  const right = currentNode.comparableValues;
  let differences = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      differences += 1;
      if (differences >= maxExclusive) return differences;
    }
  }
  return differences;
}

function buildFieldChanges({
  beforeNode,
  afterNode,
  lookups,
}: {
  beforeNode: IndexedDiffItem;
  afterNode: IndexedDiffItem;
  lookups: ReferenceLookups;
}): EstimateDiffFieldChange[] {
  if (beforeNode.fingerprint === afterNode.fingerprint) {
    return [];
  }

  const fieldDefinitions =
    beforeNode.entityType === "section"
      ? SECTION_FIELD_DEFINITIONS
      : LINE_FIELD_DEFINITIONS;
  const beforeValues = beforeNode.comparableValues;
  const afterValues = afterNode.comparableValues;

  const changes: EstimateDiffFieldChange[] = [];

  for (let index = 0; index < fieldDefinitions.length; index += 1) {
    if (beforeValues[index] === afterValues[index]) continue;

    const definition = fieldDefinitions[index]!;
    changes.push({
      field: definition.key,
      label: definition.label,
      kind: definition.kind,
      beforeValue: resolveReferenceLabel(beforeValues[index]!, definition, lookups),
      afterValue: resolveReferenceLabel(afterValues[index]!, definition, lookups),
    });
  }

  return changes;
}

function getParentKey(parentId: string | null) {
  return parentId ?? ROOT_PARENT_KEY;
}

function buildDiffTree(items: EstimateItemRow[]): DiffTree {
  const groupedByParent = new Map<string, EstimateItemRow[]>();
  items.forEach((item) => {
    const key = getParentKey(item.parent_id);
    const siblings = groupedByParent.get(key) ?? [];
    siblings.push(item);
    groupedByParent.set(key, siblings);
  });

  groupedByParent.forEach((siblings) => siblings.sort(sortByPositionThenId));

  const childrenByParent = new Map<string, IndexedDiffItem[]>();
  const visitedSections = new Set<string>();
  let order = 0;

  const walk = (parentId: string | null) => {
    const siblings = groupedByParent.get(getParentKey(parentId)) ?? [];
    const indexedSiblings: IndexedDiffItem[] = [];

    siblings.forEach((item) => {
      const title = item.title.trim();
      const entityType: DiffEntityType =
        item.item_type === "section" ? "section" : "line";

      const { comparableValues, fingerprint } = buildComparableValues(
        item,
        entityType
      );

      const indexedItem: IndexedDiffItem = {
        item,
        entityType,
        title,
        order,
        comparableValues,
        fingerprint,
      };

      indexedSiblings.push(indexedItem);
      order += 1;

      if (item.item_type === "section") {
        if (visitedSections.has(item.id)) {
          return;
        }

        visitedSections.add(item.id);
        walk(item.id);
      }
    });

    childrenByParent.set(getParentKey(parentId), indexedSiblings);
  };

  walk(null);
  return childrenByParent;
}

function getChildrenByParent(
  tree: DiffTree,
  parentId: string | null
): IndexedDiffItem[] {
  return tree.get(getParentKey(parentId)) ?? [];
}

/** Walks a filled choice table back from its last cell. Column 0 always reads as
 * CHOICE_REMOVE, so the last branch always has a current node left to add. */
function emitAlignment(
  input: AlignSliceInput,
  choiceAt: (i: number, j: number) => number
) {
  const {
    previousSiblings,
    prevStart,
    prevEnd,
    currentSiblings,
    currStart,
    currEnd,
    lookups,
    out,
  } = input;
  const reversed: AlignedSiblingPair[] = [];
  let i = prevEnd - prevStart;
  let j = currEnd - currStart;
  while (i > 0 || j > 0) {
    const choice = choiceAt(i, j);
    if (choice === CHOICE_MATCH && i > 0 && j > 0) {
      const previousNode = previousSiblings[prevStart + i - 1]!;
      const currentNode = currentSiblings[currStart + j - 1]!;
      reversed.push({
        previousNode,
        currentNode,
        fieldChanges: buildFieldChanges({
          beforeNode: previousNode,
          afterNode: currentNode,
          lookups,
        }),
      });
      i -= 1;
      j -= 1;
    } else if (choice === CHOICE_REMOVE && i > 0) {
      reversed.push({
        previousNode: previousSiblings[prevStart + i - 1]!,
        currentNode: null,
        fieldChanges: [],
      });
      i -= 1;
    } else {
      reversed.push({
        previousNode: null,
        currentNode: currentSiblings[currStart + j - 1]!,
        fieldChanges: [],
      });
      j -= 1;
    }
  }

  for (let index = reversed.length - 1; index >= 0; index -= 1) {
    out.push(reversed[index]!);
  }
}

function alignSliceExactDp(input: AlignSliceInput) {
  const { previousSiblings, prevStart, prevEnd, currentSiblings, currStart, currEnd } =
    input;
  const m = prevEnd - prevStart;
  const n = currEnd - currStart;
  const stride = n + 1;
  let prevRow = new Int32Array(stride);
  let currRow = new Int32Array(stride);
  const choices = new Uint8Array((m + 1) * stride);

  for (let j = 1; j <= n; j += 1) {
    prevRow[j] = j * INSERT_OR_REMOVE_COST;
    choices[j] = CHOICE_ADD;
  }

  for (let i = 1; i <= m; i += 1) {
    const rowOffset = i * stride;
    currRow[0] = i * INSERT_OR_REMOVE_COST;
    choices[rowOffset] = CHOICE_REMOVE;
    const previousNode = previousSiblings[prevStart + i - 1]!;

    for (let j = 1; j <= n; j += 1) {
      const removeCost = prevRow[j]! + INSERT_OR_REMOVE_COST;
      const addCost = currRow[j - 1]! + INSERT_OR_REMOVE_COST;
      const minIndel = removeCost <= addCost ? removeCost : addCost;
      let bestCost = minIndel;
      let bestChoice = removeCost <= addCost ? CHOICE_REMOVE : CHOICE_ADD;

      const currentNode = currentSiblings[currStart + j - 1]!;
      if (previousNode.entityType === currentNode.entityType) {
        const diagCost = prevRow[j - 1]!;
        const maxAllowedDiff = minIndel - diagCost;
        if (maxAllowedDiff >= 0) {
          const diff = countFieldDifferences(
            previousNode,
            currentNode,
            maxAllowedDiff + 1
          );
          const matchCost = diagCost + diff;
          if (matchCost <= minIndel) {
            bestCost = matchCost;
            bestChoice = CHOICE_MATCH;
          }
        }
      }

      currRow[j] = bestCost;
      choices[rowOffset + j] = bestChoice;
    }

    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }

  emitAlignment(input, (i, j) => choices[i * stride + j]!);
}

function alignSliceBandedDp(input: AlignSliceInput) {
  const { previousSiblings, prevStart, prevEnd, currentSiblings, currStart, currEnd } =
    input;
  const m = prevEnd - prevStart;
  const n = currEnd - currStart;
  const band = Math.max(MIN_DP_BAND_RADIUS, Math.abs(m - n) + MIN_DP_BAND_RADIUS);
  const bandWidth = 2 * band + 1;
  const INF = 0x3fffffff;

  let prevRow = new Int32Array(bandWidth);
  let currRow = new Int32Array(bandWidth);
  prevRow.fill(INF);
  const choices = new Uint8Array((m + 1) * bandWidth);

  const row0Max = Math.min(n, band);
  for (let j = 0; j <= row0Max; j += 1) {
    const slot = j + band;
    prevRow[slot] = j * INSERT_OR_REMOVE_COST;
    choices[slot] = j === 0 ? CHOICE_MATCH : CHOICE_ADD;
  }

  for (let i = 1; i <= m; i += 1) {
    currRow.fill(INF);
    const rowOffset = i * bandWidth;
    const jMin = Math.max(0, i - band);
    const jMax = Math.min(n, i + band);
    const previousNode = previousSiblings[prevStart + i - 1]!;

    for (let j = jMin; j <= jMax; j += 1) {
      const slot = j - i + band;
      if (j === 0) {
        currRow[slot] = i * INSERT_OR_REMOVE_COST;
        choices[rowOffset + slot] = CHOICE_REMOVE;
        continue;
      }

      const removeBase = slot + 1 < bandWidth ? prevRow[slot + 1]! : INF;
      const removeCost = removeBase < INF ? removeBase + INSERT_OR_REMOVE_COST : INF;
      const addBase = slot > 0 ? currRow[slot - 1]! : INF;
      const addCost = addBase < INF ? addBase + INSERT_OR_REMOVE_COST : INF;
      const minIndel = removeCost <= addCost ? removeCost : addCost;
      let bestCost = minIndel;
      let bestChoice = removeCost <= addCost ? CHOICE_REMOVE : CHOICE_ADD;

      const diagCost = prevRow[slot]!;
      const currentNode = currentSiblings[currStart + j - 1]!;
      if (diagCost < INF && previousNode.entityType === currentNode.entityType) {
        const maxAllowedDiff = minIndel - diagCost;
        if (maxAllowedDiff >= 0) {
          const diff = countFieldDifferences(
            previousNode,
            currentNode,
            maxAllowedDiff + 1
          );
          const matchCost = diagCost + diff;
          if (matchCost <= minIndel) {
            bestCost = matchCost;
            bestChoice = CHOICE_MATCH;
          }
        }
      }

      currRow[slot] = bestCost;
      choices[rowOffset + slot] = bestChoice;
    }

    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }

  emitAlignment(input, (i, j) => {
    const slot = j - i + band;
    return slot >= 0 && slot < bandWidth ? choices[i * bandWidth + slot]! : CHOICE_REMOVE;
  });
}

function findUniqueAnchors(
  previousSiblings: IndexedDiffItem[],
  prevStart: number,
  prevEnd: number,
  currentSiblings: IndexedDiffItem[],
  currStart: number,
  currEnd: number
): Array<{ prevIndex: number; currIndex: number }> {
  const prevUnique = new Map<string, number>();
  for (let i = prevStart; i < prevEnd; i += 1) {
    const fp = previousSiblings[i]!.fingerprint;
    prevUnique.set(fp, prevUnique.has(fp) ? -1 : i);
  }

  const currUnique = new Map<string, number>();
  for (let j = currStart; j < currEnd; j += 1) {
    const fp = currentSiblings[j]!.fingerprint;
    currUnique.set(fp, currUnique.has(fp) ? -1 : j);
  }

  const candidates: Array<{ prevIndex: number; currIndex: number }> = [];
  for (let i = prevStart; i < prevEnd; i += 1) {
    const fp = previousSiblings[i]!.fingerprint;
    if (prevUnique.get(fp) !== i) continue;
    const currIndex = currUnique.get(fp);
    if (currIndex !== undefined && currIndex >= 0) {
      candidates.push({ prevIndex: i, currIndex });
    }
  }

  if (candidates.length <= 1) {
    return candidates;
  }

  const tailCandidateIndexes: number[] = [];
  const parent = new Int32Array(candidates.length);
  parent.fill(-1);

  for (let index = 0; index < candidates.length; index += 1) {
    const currIndex = candidates[index]!.currIndex;
    let low = 0;
    let high = tailCandidateIndexes.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (candidates[tailCandidateIndexes[mid]!]!.currIndex < currIndex) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    if (low > 0) {
      parent[index] = tailCandidateIndexes[low - 1]!;
    }
    tailCandidateIndexes[low] = index;
  }

  const lisLength = tailCandidateIndexes.length;
  const anchors = new Array<{ prevIndex: number; currIndex: number }>(lisLength);
  let cursor = tailCandidateIndexes[lisLength - 1]!;
  for (let pos = lisLength - 1; pos >= 0; pos -= 1) {
    anchors[pos] = candidates[cursor]!;
    cursor = parent[cursor]!;
  }
  return anchors;
}

function alignSliceRange(input: AlignSliceInput & { allowAnchoring: boolean }) {
  const { previousSiblings, currentSiblings, out } = input;
  let { prevStart, prevEnd, currStart, currEnd } = input;

  while (
    prevStart < prevEnd &&
    currStart < currEnd &&
    previousSiblings[prevStart]!.fingerprint === currentSiblings[currStart]!.fingerprint
  ) {
    out.push({
      previousNode: previousSiblings[prevStart]!,
      currentNode: currentSiblings[currStart]!,
      fieldChanges: [],
    });
    prevStart += 1;
    currStart += 1;
  }

  let suffixCount = 0;
  while (
    prevStart < prevEnd &&
    currStart < currEnd &&
    previousSiblings[prevEnd - 1]!.fingerprint === currentSiblings[currEnd - 1]!.fingerprint
  ) {
    prevEnd -= 1;
    currEnd -= 1;
    suffixCount += 1;
  }

  const m = prevEnd - prevStart;
  const n = currEnd - currStart;

  if (m === 0) {
    for (let j = currStart; j < currEnd; j += 1) {
      out.push({
        previousNode: null,
        currentNode: currentSiblings[j]!,
        fieldChanges: [],
      });
    }
  } else if (n === 0) {
    for (let i = prevStart; i < prevEnd; i += 1) {
      out.push({
        previousNode: previousSiblings[i]!,
        currentNode: null,
        fieldChanges: [],
      });
    }
  } else {
    const anchors =
      m * n > DIRECT_DP_CELL_LIMIT && input.allowAnchoring
        ? findUniqueAnchors(
            previousSiblings,
            prevStart,
            prevEnd,
            currentSiblings,
            currStart,
            currEnd
          )
        : [];
    if (anchors.length > 0) {
      let gapPrevStart = prevStart;
      let gapCurrStart = currStart;
      for (const anchor of anchors) {
        alignSliceRange({
          ...input,
          prevStart: gapPrevStart,
          prevEnd: anchor.prevIndex,
          currStart: gapCurrStart,
          currEnd: anchor.currIndex,
          allowAnchoring: false,
        });
        out.push({
          previousNode: previousSiblings[anchor.prevIndex]!,
          currentNode: currentSiblings[anchor.currIndex]!,
          fieldChanges: [],
        });
        gapPrevStart = anchor.prevIndex + 1;
        gapCurrStart = anchor.currIndex + 1;
      }
      alignSliceRange({
        ...input,
        prevStart: gapPrevStart,
        prevEnd,
        currStart: gapCurrStart,
        currEnd,
        allowAnchoring: false,
      });
    } else {
      const alignSlice =
        m * n <= BANDED_DP_CELL_THRESHOLD ? alignSliceExactDp : alignSliceBandedDp;
      alignSlice({ ...input, prevStart, prevEnd, currStart, currEnd });
    }
  }

  for (let offset = 0; offset < suffixCount; offset += 1) {
    out.push({
      previousNode: previousSiblings[prevEnd + offset]!,
      currentNode: currentSiblings[currEnd + offset]!,
      fieldChanges: [],
    });
  }
}

function alignSiblingPairs(input: {
  previousSiblings: IndexedDiffItem[];
  currentSiblings: IndexedDiffItem[];
  lookups: ReferenceLookups;
}): AlignedSiblingPair[] {
  const { previousSiblings, currentSiblings, lookups } = input;
  const aligned: AlignedSiblingPair[] = [];
  alignSliceRange({
    previousSiblings,
    prevStart: 0,
    prevEnd: previousSiblings.length,
    currentSiblings,
    currStart: 0,
    currEnd: currentSiblings.length,
    lookups,
    allowAnchoring: true,
    out: aligned,
  });
  return aligned;
}

function computeVersionTotals(
  details: EstimateVersionDetailsForDiff
): EstimateDiffComputedTotals {
  return {
    totalHtCents: details.version.total_ht_cents,
    totalTtcCents: details.version.total_ttc_cents,
  };
}

export function normalizeEstimateDiffMode(
  value: string | null | undefined
): EstimateDiffMode {
  return value === "side-by-side" ? "side-by-side" : "inline";
}

export function buildEstimateDiff(input: {
  previous: EstimateVersionDetailsForDiff;
  current: EstimateVersionDetailsForDiff;
}): EstimateDiffResult {
  const previousTree = buildDiffTree(input.previous.items);
  const currentTree = buildDiffTree(input.current.items);

  const lookups = buildReferenceLookups(input.previous, input.current);
  const entries: EstimateDiffEntry[] = [];

  const appendSubtree = (
    changeType: "added" | "removed",
    node: IndexedDiffItem,
    sectionPath: string[]
  ) => {
    const removed = changeType === "removed";
    entries.push({
      key: `${changeType}:${node.item.id}`,
      entityType: node.entityType,
      changeType,
      sectionPath: [...sectionPath],
      title: node.title,
      beforeItem: removed ? node.item : null,
      afterItem: removed ? null : node.item,
      fieldChanges: [],
      sortOrder: removed ? node.order * 2 + 1 : node.order * 2,
    });

    if (node.entityType !== "section") return;

    const nextPath = [...sectionPath, node.title];
    getChildrenByParent(removed ? previousTree : currentTree, node.item.id).forEach(
      (childNode) => appendSubtree(changeType, childNode, nextPath)
    );
  };

  const diffSiblings = (inputSiblings: {
    previousParentId: string | null;
    currentParentId: string | null;
    previousSectionPath: string[];
    currentSectionPath: string[];
  }) => {
    const previousSiblings = getChildrenByParent(
      previousTree,
      inputSiblings.previousParentId
    );
    const currentSiblings = getChildrenByParent(
      currentTree,
      inputSiblings.currentParentId
    );

    const alignedPairs = alignSiblingPairs({
      previousSiblings,
      currentSiblings,
      lookups,
    });

    alignedPairs.forEach((alignedPair) => {
      if (alignedPair.previousNode && alignedPair.currentNode) {
        if (alignedPair.fieldChanges.length > 0) {
          entries.push({
            key: `modified:${alignedPair.previousNode.item.id}:${alignedPair.currentNode.item.id}`,
            entityType: alignedPair.currentNode.entityType,
            changeType: "modified",
            sectionPath: [...inputSiblings.currentSectionPath],
            title: alignedPair.currentNode.title,
            beforeItem: alignedPair.previousNode.item,
            afterItem: alignedPair.currentNode.item,
            fieldChanges: alignedPair.fieldChanges,
            sortOrder: alignedPair.currentNode.order * 2,
          });
        }

        if (alignedPair.currentNode.entityType === "section") {
          diffSiblings({
            previousParentId: alignedPair.previousNode.item.id,
            currentParentId: alignedPair.currentNode.item.id,
            previousSectionPath: [
              ...inputSiblings.previousSectionPath,
              alignedPair.previousNode.title,
            ],
            currentSectionPath: [
              ...inputSiblings.currentSectionPath,
              alignedPair.currentNode.title,
            ],
          });
        }

        return;
      }

      if (alignedPair.previousNode) {
        appendSubtree(
          "removed",
          alignedPair.previousNode,
          inputSiblings.previousSectionPath
        );
        return;
      }

      if (alignedPair.currentNode) {
        appendSubtree(
          "added",
          alignedPair.currentNode,
          inputSiblings.currentSectionPath
        );
      }
    });
  };

  diffSiblings({
    previousParentId: null,
    currentParentId: null,
    previousSectionPath: [],
    currentSectionPath: [],
  });

  entries.sort((left, right) => left.sortOrder - right.sortOrder);
  const previousTotals = computeVersionTotals(input.previous);
  const currentTotals = computeVersionTotals(input.current);

  let addedCount = 0;
  let removedCount = 0;
  let modifiedCount = 0;
  for (const entry of entries) {
    if (entry.changeType === "added") addedCount += 1;
    else if (entry.changeType === "removed") removedCount += 1;
    else modifiedCount += 1;
  }

  const summary: EstimateDiffSummary = {
    addedCount,
    removedCount,
    modifiedCount,
    deltaHtCents: currentTotals.totalHtCents - previousTotals.totalHtCents,
    deltaTtcCents: currentTotals.totalTtcCents - previousTotals.totalTtcCents,
    previousTotals,
    currentTotals,
  };

  return {
    entries,
    summary,
  };
}
