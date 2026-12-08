/**
 * Reprise des prix (docs/metier/reprise-des-prix.md) : du choix confirmé aux mises à jour de l'écrivain de lot v3.
 * Seules les saisies de prix de l'article de référence sont copiées ; le métré (quantité), la désignation, l'unité,
 * la TVA et la catégorie de la ligne restent les siens. Les rôles de main-d'œuvre appartiennent au propriétaire de
 * l'affaire : celui de la référence est repris par son nom, ou la reprise est refusée en le nommant.
 * Même client, même prix au centime (décision du 08/12/2026) : un PU imposé de la référence est repris tel quel ;
 * sinon, « Reprendre les PU vendus à l'identique » impose le PU vendu de la référence quand les saisies reprises
 * donnent un autre PU dans ce devis (coefficients de vente ou taux horaires différents).
 */
import { foldText } from "@/lib/text/fold";
import type { Database } from "@/types/database";

type ItemRow = Database["public"]["Tables"]["estimate_items"]["Row"];

export const PRICE_REUSE_COPIED_FIELDS = [
  "line_nature", "pricing_status", "unit_price_ht_cents", "supply_type_id", "k_fo",
  "h_mo_per_unit", "h_mo_atelier_per_unit", "h_mo_chantier_per_unit", "h_mo_majoration",
  "k_mo", "k_mo_atelier", "k_mo_chantier", "labor_role_id", "labor_role_atelier_id", "labor_role_chantier_id",
  "imposed_pu_ht_cents",
] as const;

/** Au plus une écriture atomique de l'écrivain v3 (même borne que les copies, v3-section-copy.ts). */
export const PRICE_REUSE_MAX_SELECTIONS = 1000;

type CopiedField = (typeof PRICE_REUSE_COPIED_FIELDS)[number];
export type PriceReuseItem = Pick<ItemRow, "id" | "item_type" | "title" | "unit_code" | "selected_supplier_price_id" |
  Exclude<CopiedField, "imposed_pu_ht_cents">> &
  Pick<Partial<ItemRow>, "fo_price_origin" | "fo_provision" | "k_fo_manual" | "imposed_pu_ht_cents" | "pu_ht_cents">;
export type PriceReuseRole = { id: string; name: string };
export type PriceReuseSelection = { line_id: string; reference_line_id: string };
/** The writer refuses `null` for these inputs: an absent reference value leaves the line's own value. */
const NON_NULL_FIELDS = new Set(["line_nature", "pricing_status", "unit_price_ht_cents", "k_fo", "h_mo_majoration", "k_mo"] as const);
type NonNullField = typeof NON_NULL_FIELDS extends Set<infer T> ? T : never;
export type PriceReuseUpdateData = { [K in NonNullField]?: NonNullable<ItemRow[K]> } &
  { [K in Exclude<CopiedField, NonNullField>]?: ItemRow[K] } & { selected_supplier_price_id?: null; fo_price_origin?: null; k_fo_manual?: boolean };
export type PriceReuseOperation = { op: "update"; id: string; data: PriceReuseUpdateData };

export type PriceReusePlanErrorCode =
  | "PRICE_REUSE_TOO_MANY"
  | "PRICE_REUSE_DUPLICATE_LINE"
  | "PRICE_REUSE_LINE_NOT_FOUND"
  | "PRICE_REUSE_REFERENCE_NOT_FOUND"
  | "PRICE_REUSE_REFERENCE_NOT_PRICED"
  | "PRICE_REUSE_UNIT_MISMATCH"
  | "PRICE_REUSE_LABOR_ROLE_MISSING"
  | "PRICE_REUSE_LABOR_ROLE_AMBIGUOUS";

export class PriceReusePlanError extends Error {
  constructor(readonly code: PriceReusePlanErrorCode, message: string, readonly lineId: string | null = null) {
    super(message);
    this.name = "PriceReusePlanError";
  }
}

const ROLE_FIELDS = ["labor_role_id", "labor_role_atelier_id", "labor_role_chantier_id"] as const;
const roleKey = (name: string) => foldText(name).trim().replace(/\s+/g, " ");
const unitOf = (code: string | null) => code?.trim().toLowerCase() || null;
/** A line « priced » at 0 € without hours nor imposed PU is an unfilled line, not a price. */
export const hasPriceReuseInput = (item: Pick<ItemRow, "unit_price_ht_cents" | "h_mo_per_unit" | "h_mo_atelier_per_unit" |
  "h_mo_chantier_per_unit"> & { imposed_pu_ht_cents?: number | null }) => (item.unit_price_ht_cents ?? 0) > 0 ||
  (item.imposed_pu_ht_cents ?? 0) > 0 ||
  [item.h_mo_per_unit, item.h_mo_atelier_per_unit, item.h_mo_chantier_per_unit].some((hours) => Number(hours ?? 0) > 0);

/**
 * PU imposé d'une ligne reprise : celui de la référence s'il y en a un, tel quel ; sinon, avec « Reprendre les PU
 * vendus à l'identique », le PU vendu de la référence dès que les saisies reprises donnent un autre PU dans ce devis
 * (`reusedPu`, nul s'il est incalculable) ; sinon aucun (PU calculé).
 */
export function soldPuToImpose(
  reference: { pu_ht_cents?: number | null; imposed_pu_ht_cents?: number | null },
  reusedPu: number | null,
  reuseSoldPu: boolean
): number | null {
  if (reference.imposed_pu_ht_cents != null) return reference.imposed_pu_ht_cents;
  const sold = reference.pu_ht_cents ?? null;
  if (!reuseSoldPu || sold === null || sold <= 0) return null;
  return reusedPu === sold ? null : sold;
}

type RoleMapping = {
  targetRoleIds: ReadonlySet<string>;
  targetRolesByName: ReadonlyMap<string, string[]>;
  referenceRoleNames: ReadonlyMap<string, string>;
};

function roleMapping(targetRoles: readonly PriceReuseRole[], referenceRoles: readonly PriceReuseRole[]): RoleMapping {
  const targetRolesByName = new Map<string, string[]>();
  for (const role of targetRoles) {
    targetRolesByName.set(roleKey(role.name), [...(targetRolesByName.get(roleKey(role.name)) ?? []), role.id]);
  }
  return {
    targetRoleIds: new Set(targetRoles.map((role) => role.id)),
    targetRolesByName,
    referenceRoleNames: new Map(referenceRoles.map((role) => [role.id, role.name])),
  };
}

/** Rôles de la référence dans ce devis (par nom), ou le refus nommé. */
function mapReferenceRoles(reference: PriceReuseItem, title: string, lineId: string | null, mapping: RoleMapping) {
  const mapped: Partial<Record<(typeof ROLE_FIELDS)[number], string>> = {};
  for (const field of ROLE_FIELDS) {
    const roleId = reference[field];
    if (!roleId || mapping.targetRoleIds.has(roleId)) continue;
    const name = mapping.referenceRoleNames.get(roleId);
    const sameName = name ? mapping.targetRolesByName.get(roleKey(name)) ?? [] : [];
    if (sameName.length > 1) {
      throw new PriceReusePlanError("PRICE_REUSE_LABOR_ROLE_AMBIGUOUS",
        `« ${title} » : plusieurs rôles « ${name} » existent dans ce devis. Renommez-les pour lever ` +
          "l’ambiguïté, puis relancez la reprise.", lineId);
    }
    const target = sameName[0];
    if (!target) {
      throw new PriceReusePlanError("PRICE_REUSE_LABOR_ROLE_MISSING",
        `« ${title} » : le rôle de main-d’œuvre « ${name ?? "inconnu"} » de la référence n’existe pas dans ce devis. ` +
          "Créez-le avec son taux horaire, puis relancez la reprise.", lineId);
    }
    mapped[field] = target;
  }
  return mapped;
}

/** Saisies de prix d'une référence telles qu'une reprise les écrit (K FO avec sa provision, rôles de ce devis). */
function reusedPriceData(reference: PriceReuseItem, mapping: RoleMapping, title: string, lineId: string | null) {
  const data = Object.fromEntries(PRICE_REUSE_COPIED_FIELDS.flatMap((field) => {
    const value = reference[field] ?? null;
    return value === null && (NON_NULL_FIELDS as Set<string>).has(field) ? [] : [[field, value]];
  })) as PriceReuseUpdateData;
  data.k_fo = Number(((reference.k_fo ?? 1) * Number(reference.fo_provision ?? 1)).toFixed(6));
  data.k_fo_manual = true;
  data.pricing_status = "priced";
  data.fo_price_origin = null;
  Object.assign(data, mapReferenceRoles(reference, title, lineId, mapping));
  return data;
}

/**
 * Saisies que chaque article de référence donnerait à une ligne de ce devis (sans PU imposé), pour calculer le PU des
 * saisies reprises. Un article dont un rôle ne se reprend pas est omis : sa reprise est refusée par son nom.
 */
export function planReusedPriceInputs(input: {
  references: readonly PriceReuseItem[];
  targetRoles: readonly PriceReuseRole[];
  referenceRoles: readonly PriceReuseRole[];
}): Array<{ referenceId: string; data: PriceReuseUpdateData }> {
  const mapping = roleMapping(input.targetRoles, input.referenceRoles);
  return input.references.flatMap((reference) => {
    try {
      return [{ referenceId: reference.id, data: { ...reusedPriceData(reference, mapping, reference.title, null), imposed_pu_ht_cents: null } }];
    } catch (error) {
      if (error instanceof PriceReusePlanError) return [];
      throw error;
    }
  });
}
const sameValue = (left: unknown, right: unknown) =>
  typeof left === "number" || typeof right === "number"
    ? left !== null && right !== null && left !== undefined && right !== undefined && Number(left) === Number(right)
    : (left ?? null) === (right ?? null);

/** Pure: the caller has read both versions and the roles of both project owners. Throws a named refusal. */
export function planPriceReuseOperations(input: {
  targets: readonly PriceReuseItem[];
  references: readonly PriceReuseItem[];
  selections: readonly PriceReuseSelection[];
  targetRoles: readonly PriceReuseRole[];
  referenceRoles: readonly PriceReuseRole[];
  /** PU imposé de chaque article de référence repris (`soldPuToImpose`) ; absent = celui de la référence, tel quel. */
  imposedPuByReferenceId?: ReadonlyMap<string, number | null>;
}): { operations: PriceReuseOperation[]; unchanged: string[] } {
  if (input.selections.length > PRICE_REUSE_MAX_SELECTIONS) {
    throw new PriceReusePlanError("PRICE_REUSE_TOO_MANY",
      `Une reprise porte sur ${PRICE_REUSE_MAX_SELECTIONS} lignes au plus. Reprenez les prix en plusieurs fois.`);
  }
  const targets = new Map(input.targets.filter((item) => item.item_type === "line").map((item) => [item.id, item]));
  const references = new Map(input.references.map((item) => [item.id, item]));
  const mapping = roleMapping(input.targetRoles, input.referenceRoles);
  const seen = new Set<string>();
  const operations: PriceReuseOperation[] = [];
  const unchanged: string[] = [];

  for (const selection of input.selections) {
    if (seen.has(selection.line_id)) {
      throw new PriceReusePlanError("PRICE_REUSE_DUPLICATE_LINE", "Une même ligne ne peut recevoir qu’un seul prix.", selection.line_id);
    }
    seen.add(selection.line_id);
    const target = targets.get(selection.line_id);
    if (!target) {
      throw new PriceReusePlanError("PRICE_REUSE_LINE_NOT_FOUND",
        "Une ligne choisie n’existe plus dans ce devis. Relancez la comparaison.", selection.line_id);
    }
    const reference = references.get(selection.reference_line_id);
    if (!reference) {
      throw new PriceReusePlanError("PRICE_REUSE_REFERENCE_NOT_FOUND",
        `L’article choisi pour « ${target.title} » n’existe plus dans le devis de référence. Relancez la comparaison.`, target.id);
    }
    if (reference.item_type !== "line" || reference.pricing_status !== "priced" || !hasPriceReuseInput(reference)) {
      throw new PriceReusePlanError("PRICE_REUSE_REFERENCE_NOT_PRICED",
        `« ${reference.title} » n’est pas chiffré dans le devis de référence : son prix ne peut pas être repris.`, target.id);
    }
    const targetUnit = unitOf(target.unit_code);
    const referenceUnit = unitOf(reference.unit_code);
    if (!targetUnit || targetUnit !== referenceUnit) {
      throw new PriceReusePlanError("PRICE_REUSE_UNIT_MISMATCH",
        `« ${target.title} » est ${targetUnit ? `en ${targetUnit}` : "sans unité"} et l’article de référence en ` +
          `${referenceUnit ?? "unité inconnue"} : le prix ne peut pas être repris.`, target.id);
    }
    const data = reusedPriceData(reference, mapping, target.title, target.id);
    if (input.imposedPuByReferenceId?.has(reference.id)) {
      data.imposed_pu_ht_cents = input.imposedPuByReferenceId.get(reference.id) ?? null;
    }
    // The retained supplier offer no longer explains the FO price: detach it with the reuse.
    if (target.selected_supplier_price_id) data.selected_supplier_price_id = null;
    if ((Object.keys(data) as Array<keyof PriceReuseUpdateData>).every((field) => sameValue(target[field], data[field]))) {
      unchanged.push(target.id);
      continue;
    }
    operations.push({ op: "update", id: target.id, data });
  }
  return { operations, unchanged };
}
