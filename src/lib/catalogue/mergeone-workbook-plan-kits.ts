import {
  MERGEONE_SHEETS,
  type MergeOneDataSheetKey,
} from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneRawRow } from "@/lib/catalogue/mergeone-workbook-read";
import type { CataloguePlan, MergeOneSheetPreview, PlanSnapshot } from "@/lib/catalogue/mergeone-workbook-plan";

/** Re-import of the Kits and Lignes de kit sheets. */

export type KitSnapshotKit = {
  id: string;
  name: string;
  reference_code: string | null;
  unit: string;
  description: string | null;
  updated_at: string;
};

export type KitSnapshotItem = {
  id: string;
  assembly_id: string;
  position: number;
  cost_type: string;
  product_id: string | null;
  title: string;
  default_quantity: number;
  unit: string;
  k_fo: number | null;
  k_mo: number | null;
  h_mo: number | null;
  labor_role_id: string | null;
  supply_type_id: string | null;
  unit_cost_ht_cents: number;
  loss_coeff_bp: number | null;
  yield_value: number | null;
  yield_unit: string | null;
  source_metadata: unknown;
};

export type KitSnapshotMember = {
  id: string;
  parent_assembly_id: string;
  child_assembly_id: string;
  quantity: number;
  position: number;
};

export type KitPlanSnapshot = {
  kits: KitSnapshotKit[];
  items: KitSnapshotItem[];
  members: KitSnapshotMember[];
  /** The member's own labour roles. */
  laborRoles: Array<{ id: string; name: string; is_active: boolean; user_id: string }>;
  canWrite: boolean;
  /** Articles the existing kit lines are linked to. */
  productsById: Map<string, { id: string; reference: string | null; designation: string; unit: string; unit_price_cents: number }>;
};

export type KitPayload = {
  id: string;
  is_new: boolean;
  expected_updated_at?: string;
  name: string;
  reference_code: string | null;
  unit: string;
  description: string | null;
  replace_contents: boolean;
  items: Array<Record<string, unknown>>;
  members: Array<Record<string, unknown>>;
};

export type KitPlan = { sheets: MergeOneSheetPreview[]; kits: KitPayload[] };

export type KitPlanInput = { kits?: readonly MergeOneRawRow[]; kitLines?: readonly MergeOneRawRow[] };

export function kitSheetsLookups(input: KitPlanInput) {
  return {
    kitIds: [] as string[],
    kitCodes: [] as string[],
    kitNames: [] as string[],
    productReferences: [] as string[],
    hasRows: false && Boolean(input),
  };
}

function notYet(sheet: MergeOneDataSheetKey, rows: readonly MergeOneRawRow[]): MergeOneSheetPreview {
  return {
    sheet,
    name: MERGEONE_SHEETS[sheet],
    counts: { created: 0, updated: 0, unchanged: 0, errors: rows.length },
    rows: rows.map((line) => ({
      row: line.row, label: `Ligne ${line.row}`, status: "error", changes: [], notes: [],
      errors: ["Cet onglet ne se réimporte pas encore : videz-le ou retirez-le du fichier."],
    })),
  };
}

export function planKitSheets(
  input: KitPlanInput,
  _snapshot: KitPlanSnapshot,
  _catalogue: CataloguePlan,
  _catalogueSnapshot: PlanSnapshot,
  _newId: () => string,
): KitPlan {
  const sheets: MergeOneSheetPreview[] = [];
  if (input.kits?.length) sheets.push(notYet("kits", input.kits));
  if (input.kitLines?.length) sheets.push(notYet("kitLines", input.kitLines));
  return { sheets, kits: [] };
}
