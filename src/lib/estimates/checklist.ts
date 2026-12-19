import type {
  EstimateQualityFlagKey,
  EstimateQualityFlagsByItemId,
} from "@/lib/estimate-quality";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

export const ESTIMATE_CHECKLIST_CRITERIA_KEYS = [
  "prices",
  "quantities",
  "labor_roles",
  "margin_defined",
  "validity_dates",
] as const;

export type EstimateChecklistCriterionKey =
  (typeof ESTIMATE_CHECKLIST_CRITERIA_KEYS)[number];
export type EstimateChecklistSeverity = "blocking" | "warning";
export type EstimateChecklistStatus = "complete" | "blocking" | "warning";

export type EstimateChecklistCriterion = {
  key: EstimateChecklistCriterionKey;
  label: string;
  description: string;
  severity: EstimateChecklistSeverity;
  status: EstimateChecklistStatus;
  isComplete: boolean;
  missingCount: number;
  totalCount: number;
  targetItemId: string | null;
  qualityFlag: EstimateQualityFlagKey | null;
};

export type EstimateChecklistResult = {
  criteria: EstimateChecklistCriterion[];
  totalCount: number;
  completedCount: number;
  progressPercent: number;
  status: EstimateChecklistStatus;
  blockingCount: number;
  warningCount: number;
};

export type EstimateChecklistSettingsInput = {
  margin_multiplier: number | null | undefined;
  margin_mode?: "fixed" | "tiered" | null | undefined;
  margin_tiers?: ReadonlyArray<unknown> | null | undefined;
  date_devis: string | null | undefined;
  validite_jours: number | null | undefined;
};

export type ComputeEstimateChecklistInput = {
  items: EstimateItem[];
  qualityFlagsByItemId: EstimateQualityFlagsByItemId;
  settings: EstimateChecklistSettingsInput | null;
};

type ChecklistCriterionDefinition = {
  key: EstimateChecklistCriterionKey;
  label: string;
  /** What the criterion checks: the sentence of a met criterion. */
  description: string;
  /** What is missing: the sentence of an unmet criterion, which never reads as the met one. */
  unmetDescription: (missingCount: number, totalCount: number) => string;
  severity: EstimateChecklistSeverity;
  qualityFlag: EstimateQualityFlagKey | null;
};

const NO_LINE_DESCRIPTION = "Le chiffrage ne contient aucune ligne.";

function linesAmong(missingCount: number, totalCount: number, one: string, several: string) {
  if (totalCount <= 0) return NO_LINE_DESCRIPTION;
  return missingCount === 1
    ? `1 ligne sur ${totalCount} ${one}.`
    : `${missingCount} lignes sur ${totalCount} ${several}.`;
}

const CHECKLIST_CRITERION_DEFINITIONS: ChecklistCriterionDefinition[] = [
  {
    key: "prices",
    // The purchase cost of the supply, never a sale price (TI-855): the name the editor gives it everywhere else.
    label: "Coûts de fourniture",
    description: "Toutes les lignes ont un coût d’achat de fourniture.",
    unmetDescription: (missing, total) =>
      linesAmong(missing, total, "n’a pas de coût d’achat de fourniture", "n’ont pas de coût d’achat de fourniture"),
    severity: "blocking",
    qualityFlag: "missing_price",
  },
  {
    key: "quantities",
    label: "Quantités",
    description: "Toutes les lignes ont une quantité valide.",
    unmetDescription: (missing, total) =>
      linesAmong(missing, total, "n’a pas de quantité valide", "n’ont pas de quantité valide"),
    severity: "blocking",
    qualityFlag: "missing_quantity",
  },
  {
    key: "labor_roles",
    label: "Rôles MO",
    description: "Chaque ligne avec du temps MO a un rôle sélectionné.",
    unmetDescription: (missing, total) =>
      linesAmong(missing, total, "a du temps MO sans rôle sélectionné", "ont du temps MO sans rôle sélectionné"),
    severity: "warning",
    qualityFlag: "missing_labor_role",
  },
  {
    key: "margin_defined",
    label: "Marge",
    description: "Le multiplicateur de marge est renseigné.",
    unmetDescription: () => "La marge n’est pas renseignée dans le paramétrage.",
    severity: "blocking",
    qualityFlag: null,
  },
  {
    key: "validity_dates",
    label: "Validité",
    description: "La date du devis et la validité (jours) sont renseignées.",
    unmetDescription: () => "La date du devis ou la validité (jours) n’est pas renseignée.",
    severity: "warning",
    qualityFlag: null,
  },
];

function toCriterionStatus(
  isComplete: boolean,
  severity: EstimateChecklistSeverity
): EstimateChecklistStatus {
  if (isComplete) return "complete";
  return severity === "blocking" ? "blocking" : "warning";
}

function isPositiveNumber(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function hasNonEmptyDate(value: string | null | undefined) {
  return typeof value === "string" && value.trim().length > 0;
}

function hasDefinedMargin(settings: EstimateChecklistSettingsInput | null) {
  if (!settings) return false;
  if (settings.margin_mode === "tiered") {
    return Array.isArray(settings.margin_tiers) && settings.margin_tiers.length > 0;
  }
  return isPositiveNumber(settings.margin_multiplier);
}

function countLines(items: EstimateItem[]) {
  return items.reduce((count, item) => {
    if (item.item_type !== "line") return count;
    return count + 1;
  }, 0);
}

function collectFlagStats(input: {
  items: EstimateItem[];
  qualityFlagsByItemId: EstimateQualityFlagsByItemId;
  qualityFlag: EstimateQualityFlagKey;
}) {
  let missingCount = 0;
  let targetItemId: string | null = null;

  input.items.forEach((item) => {
    if (item.item_type !== "line") return;
    const flags = input.qualityFlagsByItemId[item.id] ?? [];
    if (!flags.includes(input.qualityFlag)) return;
    missingCount += 1;
    if (!targetItemId) {
      targetItemId = item.id;
    }
  });

  return {
    missingCount,
    targetItemId,
  };
}

export function computeEstimateChecklist({
  items,
  qualityFlagsByItemId,
  settings,
}: ComputeEstimateChecklistInput): EstimateChecklistResult {
  const lineCount = countLines(items);

  const criteria = CHECKLIST_CRITERION_DEFINITIONS.map(({ unmetDescription, ...definition }) => {
    if (definition.qualityFlag) {
      const { missingCount, targetItemId } = collectFlagStats({
        items,
        qualityFlagsByItemId,
        qualityFlag: definition.qualityFlag,
      });
      // An empty estimate (0 data lines) should never be considered complete
      const isComplete = lineCount > 0 && missingCount === 0;

      return {
        ...definition,
        description: isComplete ? definition.description : unmetDescription(missingCount, lineCount),
        status: toCriterionStatus(isComplete, definition.severity),
        isComplete,
        missingCount,
        totalCount: lineCount,
        targetItemId,
      } satisfies EstimateChecklistCriterion;
    }

    if (definition.key === "margin_defined") {
      const isComplete = hasDefinedMargin(settings);
      return {
        ...definition,
        description: isComplete ? definition.description : unmetDescription(1, 1),
        status: toCriterionStatus(isComplete, definition.severity),
        isComplete,
        missingCount: isComplete ? 0 : 1,
        totalCount: 1,
        targetItemId: null,
      } satisfies EstimateChecklistCriterion;
    }

    const hasValidityDate =
      hasNonEmptyDate(settings?.date_devis) &&
      isPositiveNumber(settings?.validite_jours);
    return {
      ...definition,
      description: hasValidityDate ? definition.description : unmetDescription(1, 1),
      status: toCriterionStatus(hasValidityDate, definition.severity),
      isComplete: hasValidityDate,
      missingCount: hasValidityDate ? 0 : 1,
      totalCount: 1,
      targetItemId: null,
    } satisfies EstimateChecklistCriterion;
  });

  const completedCount = criteria.filter((criterion) => criterion.isComplete).length;
  const totalCount = criteria.length;
  const blockingCount = criteria.filter(
    (criterion) => criterion.status === "blocking"
  ).length;
  const warningCount = criteria.filter(
    (criterion) => criterion.status === "warning"
  ).length;
  const status: EstimateChecklistStatus =
    blockingCount > 0 ? "blocking" : warningCount > 0 ? "warning" : "complete";

  return {
    criteria,
    totalCount,
    completedCount,
    progressPercent:
      totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100,
    status,
    blockingCount,
    warningCount,
  };
}
