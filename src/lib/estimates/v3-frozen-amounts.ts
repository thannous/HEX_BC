/**
 * Amounts the editor shows for an engine 3 estimate: the live preview of a draft, or the frozen amounts of an issued
 * version read here. Pure module, loaded by the browser.
 *
 * The amounts are the stored columns, read and checked by `readStoredEstimateV3`. The freeze stores one cost only, the
 * version's subtotal; line costs and calculated unit prices are found again from the frozen hourly rates and labour
 * split, and kept only when that same calculation gives back every stored amount and the stored subtotal. Otherwise
 * they are unknown (null).
 */
import {
  readStoredEstimateV3,
  type EstimateV3Breakdown,
  type EstimateV3LineResult,
  type EstimateV3ResolvedParams,
  type StoredEstimateV3Item,
  type StoredEstimateV3Line,
  type StoredEstimateV3Version,
  type StoredEstimateV3View,
} from "@/lib/estimates/engine-v3";
import {
  computeEstimateV3SettingsPreview,
  readEstimateV3SettingsDraft,
  type EstimateV3PreviewLaborRole,
  type EstimateV3PreviewLine,
  type VersionSettingsColumns,
} from "@/lib/estimates/v3-settings-payload";

/** One line as the editor shows it. Its cost and its labour split are unknown (null) when the freeze does not allow finding them again. */
export type EstimateV3ShownLine =
  Omit<EstimateV3LineResult, "cost_ht_cents" | "labor_split" | "gross_mo_atelier_ht_cents" | "gross_mo_chantier_ht_cents"> & {
    cost_ht_cents: number | null;
    labor_split: boolean | null;
  };

export type EstimateV3ShownBreakdown = Pick<EstimateV3Breakdown, "totals" | "warnings"> & {
  params: Pick<EstimateV3ResolvedParams, "reverse_charge" | "sale_coefficient_fo" | "labor_split_enabled">;
  lines: EstimateV3ShownLine[];
  discount: Pick<EstimateV3Breakdown["discount"], "applied_cents">;
};

export type EstimateV3ShownPreview =
  | { breakdown: EstimateV3ShownBreakdown; error: null }
  | { breakdown: null; error: string };

export type FrozenEstimateV3Version = VersionSettingsColumns & Omit<StoredEstimateV3Version, "contractor_role">;
export type FrozenEstimateV3Item = EstimateV3PreviewLine & Omit<StoredEstimateV3Item, "item_type"> & {
  h_mo?: number | null;
  h_mo_atelier?: number | null;
  h_mo_chantier?: number | null;
};

type FrozenContext = { laborSplitEnabled: boolean; laborRoles: EstimateV3PreviewLaborRole[] };

/** The rates and split flag the version was issued with, or null when the freeze does not hold them. */
function readFrozenContext(raw: unknown): FrozenContext | null {
  const context = raw as { labor_split_enabled?: unknown; labor_roles?: unknown } | null;
  if (typeof context?.labor_split_enabled !== "boolean" || !Array.isArray(context.labor_roles)) return null;
  const laborRoles = context.labor_roles as Array<Partial<EstimateV3PreviewLaborRole> | null>;
  if (!laborRoles.every((role) => typeof role?.id === "string" && typeof role.hourly_rate_cents === "number")) return null;
  return { laborSplitEnabled: context.labor_split_enabled, laborRoles: laborRoles as EstimateV3PreviewLaborRole[] };
}

function givesBackStoredLine(line: EstimateV3LineResult, stored: StoredEstimateV3Line) {
  return line.pu_ht_cents === stored.pu_ht_cents &&
    line.gross_ht_cents === stored.gross_ht_cents &&
    line.gross_fo_ht_cents === stored.gross_fo_ht_cents &&
    line.line_total_ht_cents === stored.net_ht_cents &&
    line.snapshot_fo_ht_cents === stored.net_fo_ht_cents &&
    line.snapshot_mo_atelier_ht_cents === stored.net_mo_atelier_ht_cents &&
    line.snapshot_mo_chantier_ht_cents === stored.net_mo_chantier_ht_cents &&
    line.line_tax_cents === stored.tax_cents;
}

/** The engine's lines as they were at the freeze, or null when they cannot be proven identical to the stored ones. */
function readLinesAtFreeze(
  version: FrozenEstimateV3Version,
  items: readonly FrozenEstimateV3Item[],
  stored: StoredEstimateV3View,
  context: FrozenContext | null
): Map<string, EstimateV3LineResult> | null {
  if (!context) return null;
  const { breakdown } = computeEstimateV3SettingsPreview({ draft: readEstimateV3SettingsDraft(version), lines: items, ...context });
  if (!breakdown || breakdown.totals.cost_subtotal_cents !== stored.totals.cost_subtotal_cents) return null;
  const lines = new Map(breakdown.lines.map((line) => [line.id, line]));
  const identical = lines.size === stored.lines.length && stored.lines.every((line) => {
    const atFreeze = lines.get(line.id);
    return atFreeze !== undefined && givesBackStoredLine(atFreeze, line);
  });
  return identical ? lines : null;
}

function toHoursText(hours: number | null | undefined) {
  return hours == null ? null : String(hours);
}

/** Frozen amounts of an issued engine 3 version. Incoherent or missing ones are refused, never calculated again. */
export function readFrozenEstimateV3Preview(input: {
  version: FrozenEstimateV3Version;
  items: readonly FrozenEstimateV3Item[];
}): EstimateV3ShownPreview {
  const { version } = input;
  try {
    const items = input.items.filter((item) => item.item_type === "line");
    const stored = readStoredEstimateV3({
      version: { ...version, contractor_role: version.contractor_role ?? null },
      items: items.map((item) => ({ ...item, item_type: "line" as const })),
    });
    const context = readFrozenContext(version.calc_snapshot_context);
    const atFreeze = readLinesAtFreeze(version, items, stored, context);
    const itemById = new Map(items.map((item) => [item.id, item]));
    const coefficient = stored.totals.realized_sale_coefficient;
    return {
      error: null,
      breakdown: {
        params: {
          reverse_charge: version.contractor_role === "subcontractor",
          sale_coefficient_fo: String(version.sale_coefficient_fo),
          labor_split_enabled: context?.laborSplitEnabled ?? false,
        },
        lines: stored.lines.map((line) => {
          const item = itemById.get(line.id)!;
          const lineAtFreeze = atFreeze?.get(line.id);
          return {
            id: line.id,
            pricing_status: line.pricing_status as EstimateV3ShownLine["pricing_status"],
            tax_rate_bp: line.tax_rate_bp,
            pu_ht_cents: line.pu_ht_cents,
            computed_pu_ht_cents: lineAtFreeze?.computed_pu_ht_cents ?? null,
            pu_imposed: line.pricing_status === "priced" && item.imposed_pu_ht_cents != null,
            gross_ht_cents: line.gross_ht_cents,
            gross_fo_ht_cents: line.gross_fo_ht_cents,
            gross_mo_ht_cents: line.gross_mo_ht_cents,
            cost_ht_cents: lineAtFreeze?.cost_ht_cents ?? null,
            reduction_cents: line.gross_ht_cents - line.net_ht_cents,
            line_total_ht_cents: line.net_ht_cents,
            snapshot_fo_ht_cents: line.net_fo_ht_cents,
            snapshot_mo_ht_cents: line.net_mo_ht_cents,
            snapshot_mo_atelier_ht_cents: line.net_mo_atelier_ht_cents,
            snapshot_mo_chantier_ht_cents: line.net_mo_chantier_ht_cents,
            line_tax_cents: line.tax_cents,
            line_total_ttc_cents: line.ttc_cents,
            h_mo: toHoursText(item.h_mo),
            h_mo_atelier: toHoursText(item.h_mo_atelier),
            h_mo_chantier: toHoursText(item.h_mo_chantier),
            labor_split: lineAtFreeze?.labor_split ?? null,
          };
        }),
        totals: {
          ...stored.totals,
          realized_sale_coefficient: coefficient === null ? null : String(coefficient),
          tax_breakdown: stored.tax_breakdown,
        },
        discount: { applied_cents: stored.totals.discount_applied_cents },
        warnings: [],
      },
    };
  } catch (error) {
    return { breakdown: null, error: error instanceof Error ? error.message : "Montants figés indisponibles." };
  }
}
