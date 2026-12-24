import type { Database } from "@/types/database";
import type {
  EstimateOutlierFlagsByItemId,
  EstimateOutlierFlagKey,
} from "@/lib/estimates/outlier-detection";
import {
  lineNatureExpectsLabor,
  lineNatureExpectsSupply,
  resolveEstimateLineNature,
} from "@/lib/estimates/line-nature";

type EstimateItem = Pick<Database["public"]["Tables"]["estimate_items"]["Row"],
  | "id" | "item_type" | "pricing_status" | "quantity" | "product_id" | "k_mo_atelier" | "k_mo_chantier"
  | keyof Parameters<typeof resolveEstimateLineNature>[0]
>;

export const ESTIMATE_QUALITY_FLAG_KEYS = [
  "missing_price",
  "missing_quantity",
  "missing_labor_time",
  "missing_labor_role",
  "line_nature_mismatch",
  "supplier_price_outdated",
  "labor_split_incomplete",
  "price_outlier",
  "quantity_outlier",
  "imposed_pu_below_computed",
  "imposed_pu_below_cost",
] as const;

export type EstimateQualityFlagKey = (typeof ESTIMATE_QUALITY_FLAG_KEYS)[number];

export type EstimateQualityFlagMeta = {
  label: string;
  description: string;
};

export const ESTIMATE_QUALITY_FLAG_META: Record<
  EstimateQualityFlagKey,
  EstimateQualityFlagMeta
> = {
  missing_price: {
    label: "Prix manquant",
    description: "Le prix unitaire de fourniture est absent ou égal à 0.",
  },
  missing_quantity: {
    label: "Quantité manquante",
    description: "La quantité est absente ou égale à 0.",
  },
  missing_labor_time: {
    label: "Temps de main-d’œuvre manquant",
    description: "Le temps de main-d’œuvre est absent ou égal à 0.",
  },
  missing_labor_role: {
    label: "Rôle de main-d’œuvre manquant",
    description:
      "Un temps de main-d’œuvre est saisi mais aucun rôle n’est sélectionné.",
  },
  line_nature_mismatch: {
    label: "Nature de ligne incohérente",
    description:
      "La ligne contient des fournitures ou de la main-d’œuvre exclues par la nature sélectionnée. Corrigez la nature ou les valeurs avant publication.",
  },
  supplier_price_outdated: {
    label: "Prix fournisseur obsolète",
    description:
      "Le prix fournisseur sélectionné est obsolète selon le seuil de fraîcheur configuré.",
  },
  labor_split_incomplete: {
    label: "Split MO incomplet",
    description:
      "Le split atelier/chantier est incomplet : une seule des deux composantes est renseignée.",
  },
  price_outlier: {
    label: "Prix atypique",
    description:
      "Le prix unitaire est statistiquement atypique par rapport aux autres lignes comparées.",
  },
  quantity_outlier: {
    label: "Quantité atypique",
    description:
      "La quantité s’écarte nettement de celles des autres lignes de même unité.",
  },
  imposed_pu_below_computed: {
    label: "PU imposé sous le PU calculé",
    description:
      "Le PU de vente imposé est inférieur au PU que donnent les coûts et les coefficients de vente : un choix commercial à confirmer.",
  },
  imposed_pu_below_cost: {
    label: "PU imposé sous le déboursé",
    description:
      "Au PU imposé, la ligne se vend sous son déboursé sec : sa marge est négative.",
  },
};

/** Calcul moteur 3 d'une ligne, pour relire son PU imposé (sous-ensemble de `EstimateV3LineResult`). */
export type EstimateImposedPuLine = {
  pu_ht_cents: number | null;
  computed_pu_ht_cents: number | null;
  gross_ht_cents: number;
  /** Nul quand le déboursé est inconnu (version émise). */
  cost_ht_cents: number | null;
  pu_imposed: boolean;
};

/** Écart d'un PU imposé avec le PU calculé et le déboursé, ou rien si la ligne n'a pas de PU imposé. */
export function readImposedPuGap(line: EstimateImposedPuLine | null | undefined) {
  if (!line?.pu_imposed || line.pu_ht_cents === null || line.computed_pu_ht_cents === null) return null;
  const gapCents = line.pu_ht_cents - line.computed_pu_ht_cents;
  return {
    imposedCents: line.pu_ht_cents,
    computedCents: line.computed_pu_ht_cents,
    gapCents,
    gapRatio: line.computed_pu_ht_cents > 0 ? gapCents / line.computed_pu_ht_cents : null,
    belowComputed: gapCents < 0,
    belowCost: line.cost_ht_cents !== null && line.gross_ht_cents < line.cost_ht_cents,
  };
}

export type EstimateQualityFlagsByItemId = Record<string, EstimateQualityFlagKey[]>;

export type EstimateQualityFlagCounts = {
  linesCount: number;
  linesWithAnomaliesCount: number;
  totalFlagsCount: number;
  byFlag: Record<EstimateQualityFlagKey, number>;
};

function parsePositiveNumber(value: number | null) {
  if (!Number.isFinite(value ?? NaN)) return 0;
  return value ?? 0;
}

type EstimateQualityComputationOptions = {
  outlierFlagsByItemId?: EstimateOutlierFlagsByItemId;
  dismissedOutlierFlagsByItemId?: EstimateOutlierFlagsByItemId;
  staleSupplierPriceItemIds?: ReadonlySet<string>;
  isLaborSplitEnabled?: boolean;
  /** Moteur 3 : calcul des lignes à PU imposé, par identifiant (sans lui, aucun drapeau de PU imposé). */
  imposedPuLinesById?: ReadonlyMap<string, EstimateImposedPuLine>;
};

function isOutlierFlag(flag: EstimateQualityFlagKey): flag is EstimateOutlierFlagKey {
  return flag === "price_outlier" || flag === "quantity_outlier";
}

function resolveActiveOutlierFlags(input: {
  itemId: string;
  outlierFlagsByItemId?: EstimateOutlierFlagsByItemId;
  dismissedOutlierFlagsByItemId?: EstimateOutlierFlagsByItemId;
}): EstimateOutlierFlagKey[] {
  const detected = input.outlierFlagsByItemId?.[input.itemId] ?? [];
  const dismissed = new Set(
    input.dismissedOutlierFlagsByItemId?.[input.itemId] ?? []
  );

  return detected.filter((flag) => !dismissed.has(flag));
}

function hasLaborSplitPayload(item: EstimateItem) {
  return (
    (item.h_mo_atelier ?? 0) > 0 ||
    (item.labor_role_atelier_id !== null &&
      item.labor_role_atelier_id !== undefined) ||
    (item.h_mo_chantier ?? 0) > 0 ||
    (item.labor_role_chantier_id !== null &&
      item.labor_role_chantier_id !== undefined) ||
    ((item.k_mo_atelier ?? 1) !== 1) ||
    ((item.k_mo_chantier ?? 1) !== 1)
  );
}

function hasLaborValue(hours: number, roleId: string | null) {
  return hours > 0 || Boolean(roleId);
}

export function computeEstimateQualityFlagsForItem(
  item: EstimateItem,
  options?: EstimateQualityComputationOptions
): EstimateQualityFlagKey[] {
  if (item.item_type !== "line") return [];
  // Lot 2, sous-lot 2.6b (G1) : une ligne v3 non chiffrée (incluse, pour mémoire, hors lot…) n'a aucun montant
  // (P-09 : le moteur 3 l'exclut du HT et de la TVA) ; aucun contrôle de qualité ne s'y applique, pas même la
  // quantité (46 des 79 lignes de statut du lot OPTIMA hydraulique n'en ont pas). Une ligne v1 est toujours
  // « priced » (déclencheur M4) : ses drapeaux ne changent pas.
  if ((item.pricing_status ?? "priced") !== "priced") return [];

  const flags: EstimateQualityFlagKey[] = [];
  const quantity = parsePositiveNumber(item.quantity);
  const unitPriceHtCents = parsePositiveNumber(item.unit_price_ht_cents);
  const laborHours = parsePositiveNumber(item.h_mo);
  const laborRoleId = item.labor_role_id ?? null;
  const laborHoursAtelier = parsePositiveNumber(item.h_mo_atelier ?? null);
  const laborHoursChantier = parsePositiveNumber(item.h_mo_chantier ?? null);
  const laborRoleAtelierId = item.labor_role_atelier_id ?? null;
  const laborRoleChantierId = item.labor_role_chantier_id ?? null;
  const lineNature = resolveEstimateLineNature(item);
  const expectsSupply = lineNatureExpectsSupply(lineNature);
  const expectsLabor = lineNatureExpectsLabor(lineNature);
  const hasSupplyComponent =
    unitPriceHtCents > 0 ||
    Boolean(item.supply_type_id) ||
    Boolean(item.selected_supplier_price_id);
  const hasLaborComponent =
    laborHours > 0 ||
    laborHoursAtelier > 0 ||
    laborHoursChantier > 0 ||
    Boolean(laborRoleId) ||
    Boolean(laborRoleAtelierId) ||
    Boolean(laborRoleChantierId);
  const splitEnabled =
    options?.isLaborSplitEnabled ?? hasLaborSplitPayload(item);
  const effectiveLaborHours = splitEnabled
    ? laborHoursAtelier + laborHoursChantier
    : laborHours;

  // TI-539 : un article du catalogue est une fourniture. Sans coût, sur une ligne « Main-d'œuvre seule », il ne
  // devient pas gratuit en silence : le coût manque jusqu'à sa saisie, jusqu'au choix explicite POSE SEULE, ou
  // jusqu'au détachement de l'article. La nature stockée ne dit pas si elle a été choisie ou déduite (une ligne
  // avec des heures et aucun prix est déduite « Main-d'œuvre seule ») : la règle vaut donc dans les deux cas.
  const articleWithoutSupplyNature =
    lineNature === "labor_only" && Boolean(item.product_id);
  if ((expectsSupply || articleWithoutSupplyNature) && unitPriceHtCents <= 0) {
    flags.push("missing_price");
  }
  if (quantity <= 0) {
    flags.push("missing_quantity");
  }
  if (expectsLabor && effectiveLaborHours <= 0) {
    flags.push("missing_labor_time");
  }
  if (expectsLabor && !splitEnabled && laborHours > 0 && !laborRoleId) {
    flags.push("missing_labor_role");
  }
  // TI-539 : rien de fourniture ne contredit une ligne POSE SEULE. Le type de fourniture ou l'offre de l'article
  // d'origine portent les temps de pose, et un coût saisi est une petite fourniture nécessaire à la pose
  // (supportage ; réponse de Maxime du 11/11/2026).
  const contradictsNoSupply = lineNature !== "pose_only" && hasSupplyComponent;
  if (
    (lineNature === "supply_only" && hasLaborComponent) ||
    (!expectsSupply && contradictsNoSupply)
  ) {
    flags.push("line_nature_mismatch");
  }

  if (options?.staleSupplierPriceItemIds?.has(item.id)) {
    flags.push("supplier_price_outdated");
  }

  if (expectsLabor && splitEnabled) {
    const hasAtelierValues = hasLaborValue(laborHoursAtelier, laborRoleAtelierId);
    const hasChantierValues = hasLaborValue(
      laborHoursChantier,
      laborRoleChantierId
    );
    if (hasAtelierValues !== hasChantierValues) {
      flags.push("labor_split_incomplete");
    }
  }

  const activeOutlierFlags = resolveActiveOutlierFlags({
    itemId: item.id,
    outlierFlagsByItemId: options?.outlierFlagsByItemId,
    dismissedOutlierFlagsByItemId: options?.dismissedOutlierFlagsByItemId,
  });

  activeOutlierFlags.forEach((flag) => {
    if (isOutlierFlag(flag)) {
      flags.push(flag);
    }
  });

  const imposedGap = readImposedPuGap(options?.imposedPuLinesById?.get(item.id));
  if (imposedGap?.belowComputed) flags.push("imposed_pu_below_computed");
  if (imposedGap?.belowCost) flags.push("imposed_pu_below_cost");

  return flags;
}

export function computeEstimateQualityFlagsByItemId(
  items: EstimateItem[],
  options?: EstimateQualityComputationOptions
): EstimateQualityFlagsByItemId {
  const result: EstimateQualityFlagsByItemId = {};

  items.forEach((item) => {
    if (item.item_type !== "line") return;
    result[item.id] = computeEstimateQualityFlagsForItem(item, options);
  });

  return result;
}

export function countEstimateQualityFlags(
  flagsByItemId: EstimateQualityFlagsByItemId
): EstimateQualityFlagCounts {
  const byFlag = ESTIMATE_QUALITY_FLAG_KEYS.reduce(
    (acc, key) => ({ ...acc, [key]: 0 }),
    {} as Record<EstimateQualityFlagKey, number>
  );

  let linesWithAnomaliesCount = 0;
  let totalFlagsCount = 0;

  Object.values(flagsByItemId).forEach((flags) => {
    if (flags.length > 0) {
      linesWithAnomaliesCount += 1;
    }
    flags.forEach((flag) => {
      byFlag[flag] += 1;
      totalFlagsCount += 1;
    });
  });

  return {
    linesCount: Object.keys(flagsByItemId).length,
    linesWithAnomaliesCount,
    totalFlagsCount,
    byFlag,
  };
}
