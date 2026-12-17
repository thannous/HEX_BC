"use client";

import { type KeyboardEvent } from "react";

import { type EstimateEditorRowItemPatch } from "@/components/estimates/context/EstimateEditorRowActionsContext";
import type {
  CataloguePriceSuggestion,
  SupplierAlternativeKind,
} from "@/lib/estimates/catalogue-suggestions";
import { type EstimateQualityFlagKey } from "@/lib/estimate-quality";
import {
  normalizeEstimateCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import type { EstimateLineTruth } from "@/lib/estimates/line-truth";
import { majorationPercentToCoefficient } from "@/lib/estimates/majoration";
import type { ColumnKey } from "@/hooks/useColumnVisibility";
import {
  GRID_RANGE_EDGE_BOTTOM,
  GRID_RANGE_EDGE_LEFT,
  GRID_RANGE_EDGE_RIGHT,
  GRID_RANGE_EDGE_TOP,
} from "@/hooks/useGridNavigation";
import {
  type SpreadsheetCell,
  type SpreadsheetNavigationResult,
} from "@/hooks/useSpreadsheetNavigation";
import {
  parseNullableNumberInput,
  parseNumberInput,
} from "@/lib/estimates/editor-values";
import type { Database } from "@/types/database";
import { toNonEmptyString } from "@/lib/value-guards";

export type { SpreadsheetCell, SpreadsheetNavigationResult };

export type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"] & {
  selected_reference_price?: import("@/lib/estimates/reference-quantity").SelectedReferencePrice;
  selected_supplier_details?: import("@/lib/estimates/supplier-offer-conditions").SelectedSupplierDetails | null;
  source_provider?: string | null;
  source_job_id?: string | null;
  source_file_name?: string | null;
  source_page?: number | null;
  source_level?: string | null;
  source_version_number?: number | null;
  takeoff_level?: string | null;
  source_extracted_at?: string | null;
  source_extraction_date?: string | null;
  extraction_date?: string | null;
  extracted_at?: string | null;
  source_metadata?: unknown;
  line_truth?: EstimateLineTruth | null;
};

export type SupplyType = Database["public"]["Tables"]["supply_types"]["Row"];
export type LaborRole = Database["public"]["Tables"]["labor_roles"]["Row"];

// Building an Intl.NumberFormat costs far more than formatting with one, and the
// editor formats several cells per row: keep one formatter per option pair.
const NUMBER_DISPLAY_FORMATTERS = new Map<string, Intl.NumberFormat>();

function getNumberDisplayFormatter(minDecimals: number, maxDecimals: number) {
  const key = `${minDecimals}:${maxDecimals}`;
  let formatter = NUMBER_DISPLAY_FORMATTERS.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("fr-FR", {
      minimumFractionDigits: minDecimals,
      maximumFractionDigits: maxDecimals,
    });
    NUMBER_DISPLAY_FORMATTERS.set(key, formatter);
  }
  return formatter;
}

export function getMissingLaborRateMessage(
  role: LaborRole | undefined,
  laborHours: number | null | undefined
) {
  if (!role || (laborHours ?? 0) <= 0 || role.hourly_rate_cents > 0) {
    return null;
  }

  return `Le taux horaire de ${role.name} est à 0 €/h : renseignez-le dans Paramétrage pour que h MO et K MO entrent dans le P.U.`;
}

export type LaborSplitItemFields = {
  h_mo_atelier?: number | null;
  k_mo_atelier?: number | null;
  labor_role_atelier_id?: string | null;
  h_mo_chantier?: number | null;
  k_mo_chantier?: number | null;
  labor_role_chantier_id?: string | null;
};

export type ItemPatch = EstimateEditorRowItemPatch & LaborSplitItemFields;

/**
 * Derive de `ColumnKey` plutot que de le recopier : la liste etait dupliquee
 * ici, et toute colonne ajoutee au hook devait etre ajoutee a la main a cet
 * endroit sans que rien ne le signale.
 */
export type ColumnVisibilitySet = ReadonlySet<ColumnKey>;

export type {
  CataloguePriceSuggestion,
  SupplierAlternative,
  SupplierAlternativeKind,
} from "@/lib/estimates/catalogue-suggestions";

type SuggestPricesResponse = {
  query: string;
  stale_price_days: number;
  suggestions: CataloguePriceSuggestion[];
};

export const CATALOGUE_SUGGESTIONS_DEBOUNCE_MS = 300;

export const SPREADSHEET_COLUMN_KEYS = {
  title: "title",
  lineNature: "line_nature",
  quantity: "quantity",
  unit: "unit",
  unitPrice: "unit_price",
  supplyType: "supply_type",
  kFo: "k_fo",
  supplier: "supplier",
  hMo: "h_mo",
  hMoAtelier: "h_mo_atelier",
  laborRoleAtelier: "labor_role_atelier",
  kMoAtelier: "k_mo_atelier",
  hMoChantier: "h_mo_chantier",
  laborRoleChantier: "labor_role_chantier",
  kMoChantier: "k_mo_chantier",
  hMoMajoration: "h_mo_majoration",
  laborRole: "labor_role",
  kMo: "k_mo",
  pu: "pu_ht",
  total: "line_total_ht",
} as const;

export function getQualityFlagCellTarget(
  flag: EstimateQualityFlagKey,
  options: {
    isLaborSplitEnabled: boolean;
    isLaborRoleVisible: boolean;
    hideWorkshop: boolean;
  }
) {
  const hours = options.hideWorkshop ? SPREADSHEET_COLUMN_KEYS.hMoChantier : SPREADSHEET_COLUMN_KEYS.hMoAtelier;
  switch (flag) {
    case "missing_price":
      return SPREADSHEET_COLUMN_KEYS.unitPrice;
    case "missing_quantity":
      return SPREADSHEET_COLUMN_KEYS.quantity;
    case "missing_labor_time":
      return options.isLaborSplitEnabled
        ? hours
        : SPREADSHEET_COLUMN_KEYS.hMo;
    case "missing_labor_role":
      if (options.isLaborSplitEnabled) {
        return options.hideWorkshop ? SPREADSHEET_COLUMN_KEYS.laborRoleChantier : SPREADSHEET_COLUMN_KEYS.laborRoleAtelier;
      }
      return options.isLaborRoleVisible
        ? SPREADSHEET_COLUMN_KEYS.laborRole
        : null;
    case "line_nature_mismatch":
      return SPREADSHEET_COLUMN_KEYS.lineNature;
    case "labor_split_incomplete":
      return options.isLaborSplitEnabled
        ? hours
        : null;
    default:
      return null;
  }
}

const SECTION_SPREADSHEET_COLUMN_KEYS = [SPREADSHEET_COLUMN_KEYS.title];

const LINE_SPREADSHEET_COLUMN_KEYS = [
  SPREADSHEET_COLUMN_KEYS.title,
  SPREADSHEET_COLUMN_KEYS.quantity,
  SPREADSHEET_COLUMN_KEYS.unit,
  SPREADSHEET_COLUMN_KEYS.unitPrice,
  SPREADSHEET_COLUMN_KEYS.supplyType,
  SPREADSHEET_COLUMN_KEYS.kFo,
  SPREADSHEET_COLUMN_KEYS.hMo,
  SPREADSHEET_COLUMN_KEYS.hMoMajoration,
  SPREADSHEET_COLUMN_KEYS.laborRole,
  SPREADSHEET_COLUMN_KEYS.kMo,
  SPREADSHEET_COLUMN_KEYS.pu,
  SPREADSHEET_COLUMN_KEYS.total,
];

const LINE_SPREADSHEET_COLUMN_KEYS_LABOR_SPLIT = [
  SPREADSHEET_COLUMN_KEYS.title,
  SPREADSHEET_COLUMN_KEYS.quantity,
  SPREADSHEET_COLUMN_KEYS.unit,
  SPREADSHEET_COLUMN_KEYS.unitPrice,
  SPREADSHEET_COLUMN_KEYS.supplyType,
  SPREADSHEET_COLUMN_KEYS.kFo,
  SPREADSHEET_COLUMN_KEYS.hMoMajoration,
  SPREADSHEET_COLUMN_KEYS.hMoAtelier,
  SPREADSHEET_COLUMN_KEYS.laborRoleAtelier,
  SPREADSHEET_COLUMN_KEYS.kMoAtelier,
  SPREADSHEET_COLUMN_KEYS.hMoChantier,
  SPREADSHEET_COLUMN_KEYS.laborRoleChantier,
  SPREADSHEET_COLUMN_KEYS.kMoChantier,
  SPREADSHEET_COLUMN_KEYS.pu,
  SPREADSHEET_COLUMN_KEYS.total,
];

export function getSpreadsheetColumnKeys(
  itemType: EstimateItem["item_type"],
  isLaborSplitEnabled: boolean,
  includeSupplier = false,
) {
  const columns = itemType === "section"
    ? SECTION_SPREADSHEET_COLUMN_KEYS
    : isLaborSplitEnabled
      ? LINE_SPREADSHEET_COLUMN_KEYS_LABOR_SPLIT
      : LINE_SPREADSHEET_COLUMN_KEYS;
  if (!includeSupplier || itemType === "section") return columns;
  return [...columns.slice(0, 6), SPREADSHEET_COLUMN_KEYS.supplier, ...columns.slice(6)];
}

export function toCellClassName(
  navigation: SpreadsheetNavigationResult,
  cell: SpreadsheetCell,
  baseClassName: string
) {
  const classNames = [baseClassName, "estimate-cell--focusable"];

  if (navigation.isCellActive(cell)) {
    classNames.push("estimate-cell--active");
  }

  if (navigation.isCellEditing(cell)) {
    classNames.push("estimate-cell--editing");
  }

  // Range selection (grid engine only): one tint for the block and an outline
  // drawn on its outer edges, like a spreadsheet selection.
  const rangeEdges = navigation.getCellRangeEdges?.(cell) ?? 0;
  if (rangeEdges !== 0) {
    classNames.push("estimate-cell--selected");
    if (rangeEdges & GRID_RANGE_EDGE_TOP) classNames.push("estimate-cell--range-top");
    if (rangeEdges & GRID_RANGE_EDGE_RIGHT) classNames.push("estimate-cell--range-right");
    if (rangeEdges & GRID_RANGE_EDGE_BOTTOM) classNames.push("estimate-cell--range-bottom");
    if (rangeEdges & GRID_RANGE_EDGE_LEFT) classNames.push("estimate-cell--range-left");
  }

  return classNames.join(" ");
}

export function toCellKeyDownHandler(
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }

    onKeyDown(event);
  };
}

/**
 * Comme parseNumberInput mais renvoie `null` pour une saisie vide ou invalide,
 * afin de distinguer un vrai « 0 » d'un champ effacé. Utilisé par les cellules
 * de coefficient (K FO / K MO) pour retomber sur une valeur neutre plutôt que
 * d'enregistrer 0 (qui annulerait le coût fourniture / main-d'œuvre).
 */
// Source unique de l analyse numerique : voir lib/estimates/editor-values.
// `parseDecimalDraft` conserve son nom historique (cellules K FO / K MO, ou un
// champ vide doit retomber sur la valeur neutre et non sur 0).
export { parseNumberInput };
export { parseNullableNumberInput as parseDecimalDraft };
// Per-quantity readings of the grid cells, shared with the import and the paste (2.3 review).
export {
  parseAmountDraft,
  parseCoefficientDraft,
  parseLineHoursDraft,
  parseQuantityInput,
} from "@/lib/estimates/editor-values";

export function formatMajorationPercentInput(value: number | null | undefined) {
  if (!Number.isFinite(value ?? NaN)) return "100";
  const percent = (value ?? 1) * 100;
  return Number.isInteger(percent) ? String(percent) : percent.toFixed(2);
}

/**
 * « Majoration MO (%) », 100 = neutre (P-11) : renvoie le coefficient stocké, ou `null` pour un
 * champ vide (non renseigné, jamais ×0), une saisie illisible ou un coefficient hors [0 ; 10].
 */
export function parseMajorationPercentToCoefficient(value: string) {
  return majorationPercentToCoefficient(value);
}

export function normalizeAidInput(value: string) {
  const normalized = value.trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}

export function formatNumberDisplay(
  value: number,
  options?: { minDecimals?: number; maxDecimals?: number }
) {
  const minDecimals = options?.minDecimals ?? 0;
  const maxDecimals = options?.maxDecimals ?? minDecimals;
  return getNumberDisplayFormatter(minDecimals, maxDecimals).format(value);
}

export function formatCompactDate(value: string | null | undefined) {
  if (!value) return "-";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10);
  }

  return date.toLocaleDateString("fr-FR");
}

export function toAlternativeKindLabel(kind: SupplierAlternativeKind) {
  switch (kind) {
    case "best_price":
      return "Meilleur prix";
    case "most_recent":
      return "Plus recent";
    case "preferred_supplier":
      return "Fournisseur prefere";
    default:
      return kind;
  }
}

export function resolveDisplayCurrency(
  value: string | null | undefined,
  fallback: SupportedEstimateCurrency
) {
  return normalizeEstimateCurrency(value) ?? fallback;
}
export function readSourceMetadataText(item: EstimateItem, keys: string[]) {
  const itemRecord = item as Record<string, unknown>;

  for (const key of keys) {
    const directValue = toNonEmptyString(itemRecord[key]);
    if (directValue) {
      return directValue;
    }
  }

  const sourceMetadata = itemRecord.source_metadata;
  if (
    typeof sourceMetadata === "object" &&
    sourceMetadata !== null &&
    !Array.isArray(sourceMetadata)
  ) {
    const metadataRecord = sourceMetadata as Record<string, unknown>;
    for (const key of keys) {
      const metadataValue = toNonEmptyString(metadataRecord[key]);
      if (metadataValue) {
        return metadataValue;
      }
    }
  }

  return null;
}

/**
 * Lecture canonique des colonnes de MO eclatee.
 *
 * Cette copie locale retombait sur `0` la ou l'implementation de reference
 * (`@/lib/estimates/editor-items`) renvoie `null` quand la ligne ne porte
 * aucune ventilation active. La grille affichait donc « 0 » dans les cellules
 * atelier/chantier pendant que le moteur lisait « pas de split » — la 5e
 * semantique divergente que la phase B d'EST-E26 visait justement a supprimer.
 *
 * On re-exporte desormais la source unique de verite.
 */
export { readLaborSplitFields } from "@/lib/estimates/editor-items";

export function resolveApiErrorMessage(payload: unknown, fallback: string) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fallback;
  }

  const record = payload as Record<string, unknown>;
  const nestedError =
    typeof record.error === "object" &&
    record.error !== null &&
    !Array.isArray(record.error)
      ? (record.error as Record<string, unknown>)
      : null;

  if (typeof nestedError?.message === "string" && nestedError.message.trim().length > 0) {
    return nestedError.message;
  }

  if (typeof record.message === "string" && record.message.trim().length > 0) {
    return record.message;
  }

  return fallback;
}

export async function fetchCatalogueSuggestions(
  versionId: string,
  query: string,
  signal: AbortSignal,
  // TI-690: the inline popover never asks for drafts; a deliberate search does and labels them.
  options: { includeDrafts?: boolean } = {}
): Promise<CataloguePriceSuggestion[]> {
  const response = await fetch(
    `/api/estimates/${versionId}/suggest-prices?q=${encodeURIComponent(query)}${options.includeDrafts ? "&include_drafts=1" : ""}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(
      resolveApiErrorMessage(payload, "Impossible de charger les suggestions catalogue.")
    );
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }

  const envelope = payload as {
    ok?: boolean;
    data?: SuggestPricesResponse;
  };
  const suggestions =
    envelope.ok && Array.isArray(envelope.data?.suggestions)
      ? envelope.data.suggestions
      : [];

  return suggestions.slice(0, 10);
}
