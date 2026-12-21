import { formatEUR } from "@/lib/money";
import { EstimateV3Error } from "@/lib/estimates/engine-v3/errors";
import { asRecord } from "@/lib/value-guards";
import {
  hasArticleReferencePrice,
  LINE_HOURS_PER_UNIT_KEY,
  laborHoursForQuantity,
  readArticleLayingValues,
  readLineHoursPerUnit,
  roundedLaborHoursNote,
  type ArticleLayingValues,
  type AssemblyLinkedArticle,
} from "@/lib/estimates/assembly-article-link";
import type {
  CreateEstimateAssemblyPayload,
  EstimateAssemblyDetail,
  EstimateAssemblyItem,
  EstimateAssemblyLaborRole,
  EstimateAssemblySupplyType,
} from "@/lib/estimates/assemblies-client";

/** The ouvrage editor's draft: its lines and members as typed, and how they are read from and turned into a save. */

export type AssemblyEditorInput = {
  name: string;
  description?: string | null;
  referenceCode?: string | null;
  unit?: string | null;
  items: CreateEstimateAssemblyPayload["items"];
  members: NonNullable<CreateEstimateAssemblyPayload["members"]>;
};

export type AssemblyCostType = EstimateAssemblyItem["cost_type"];

/**
 * An article a line starts from: a row of the catalogue search or of the Produits page, with its reference price
 * and its laying values (kits, lots 0 and B).
 */
export type AssemblyEditorArticle = {
  id: string;
  reference?: string | null;
  designation: string;
  unit?: string | null;
  unit_price_cents?: number | null;
  is_active?: boolean;
  [key: string]: unknown;
};

export type AssemblyDraftItem = {
  key: string;
  title: string;
  unit: string;
  kFo: string;
  kMo: string;
  laborRoleId: string;
  supplyTypeId: string;
  defaultQuantity: string;
  laborHours: string;
  costType: AssemblyCostType;
  unitCostEuros: string;
  /** Historical field kept across edits. It is not a second K FO. */
  lossCoeffBp?: number;
  yieldValue: string;
  yieldUnit: string;
  sourceMetadata: unknown;
  /** The line's article: its cost is then the article's reference price, not typed. */
  productId: string | null;
  linkedArticle: AssemblyLinkedArticle | null;
  /**
   * Hours per unit from the article or the saved line, while they still determine the line's hours.
   * Typing the hours clears this rate.
   */
  laborHoursPerUnit: number | null;
  /** The linked article names a labour role of another member: it was not copied, the line says so. Not saved. */
  articleRoleNotTaken: boolean;
};

export type AssemblyDraftMember = {
  key: string;
  childAssemblyId: string;
  quantity: string;
};

export function createEmptyItem(sequence: number): AssemblyDraftItem {
  return {
    key: `item-${Date.now()}-${sequence}`,
    title: "",
    unit: "",
    kFo: "1",
    kMo: "1",
    laborRoleId: "",
    supplyTypeId: "",
    defaultQuantity: "1",
    laborHours: "0",
    costType: "material",
    unitCostEuros: "0",
    yieldValue: "",
    yieldUnit: "",
    sourceMetadata: { k_fo_manual: false },
    productId: null,
    linkedArticle: null,
    laborHoursPerUnit: null,
    articleRoleNotTaken: false,
  };
}

export function toDraftItems(
  initialValue: EstimateAssemblyDetail | null | undefined
): AssemblyDraftItem[] {
  if (!initialValue) {
    return [createEmptyItem(1)];
  }

  return initialValue.items.map((item, index) => {
    const hasStoredLaborHours = typeof item.h_mo === "number";
    const isLegacyLaborItem =
      item.cost_type === "labor" && !hasStoredLaborHours;
    const defaultQuantity = isLegacyLaborItem ? 1 : item.default_quantity;
    const laborHours = hasStoredLaborHours
      ? item.h_mo
      : item.cost_type === "labor"
        ? (item.default_quantity ?? 0)
        : 0;

    return {
      key: `${item.id}-${index}`,
      title: item.title ?? "",
      unit: item.unit ?? "",
      kFo: String(item.k_fo ?? 1),
      kMo: String(item.k_mo ?? 1),
      laborRoleId: item.labor_role_id ?? "",
      supplyTypeId: item.supply_type_id ?? "",
      defaultQuantity:
        defaultQuantity === null || defaultQuantity === undefined
          ? ""
          : String(defaultQuantity),
      laborHours: String(laborHours),
      costType: item.cost_type ?? "material",
      lossCoeffBp: item.loss_coeff_bp,
      unitCostEuros: String((item.unit_cost_ht_cents ?? 0) / 100),
      yieldValue:
        item.yield_value === null || item.yield_value === undefined
          ? ""
          : String(item.yield_value),
      yieldUnit: item.yield_unit ?? "",
      sourceMetadata: item.source_metadata ?? {},
      productId: item.product_id ?? null,
      linkedArticle: item.linked_article ?? null,
      laborHoursPerUnit: readLineHoursPerUnit(metadataRecord(item.source_metadata), defaultQuantity ?? 1, laborHours),
      articleRoleNotTaken: false,
    };
  });
}

/** The article a catalogue suggestion stands for (the search returns validated articles of the company). */
export function toLinkedArticle(item: AssemblyEditorArticle): AssemblyLinkedArticle {
  const unitPriceCents = typeof item.unit_price_cents === "number" ? item.unit_price_cents : 0;
  const validationId = typeof item.reference_price_validation_id === "string" ? item.reference_price_validation_id : null;
  return {
    id: item.id,
    reference: item.reference?.trim() || null,
    designation: item.designation,
    unit: item.unit?.trim() || null,
    unit_price_cents: unitPriceCents,
    reference_transport_mode: typeof item.reference_transport_mode === "string" ? item.reference_transport_mode : null,
    has_reference_price: hasArticleReferencePrice({ unit_price_cents: unitPriceCents, reference_price_validation_id: validationId }),
    is_active: item.is_active !== false,
  };
}

/** Links the line to the article (or replaces its article): its cost becomes the reference price. */
export function linkToArticle(item: AssemblyDraftItem, article: AssemblyLinkedArticle): Partial<AssemblyDraftItem> {
  return {
    title: article.designation,
    unit: article.unit || item.unit,
    unitCostEuros: String(article.unit_price_cents / 100),
    productId: article.id,
    linkedArticle: article,
  };
}

/** The quantity a line's hours are for: an empty quantity uses the default 1, just as on insertion in an estimate. */
export function readLineQuantity(item: Pick<AssemblyDraftItem, "defaultQuantity">) {
  return Math.max(readFiniteNumber(item.defaultQuantity, 1), 0);
}

/**
 * Kits, lot 0: the line takes the laying values the article carries (hours = hours per unit × the line's quantity,
 * role, K FO, K MO) and keeps its own where the article has none. A copy at link, editable on the line. Labour roles
 * belong to each member: a role outside the editor's list is not taken.
 */
export function copyLayingValues(
  item: AssemblyDraftItem,
  laying: ArticleLayingValues,
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id">>
): Partial<AssemblyDraftItem> {
  const patch: Partial<AssemblyDraftItem> = { laborHoursPerUnit: laying.labor_hours_per_unit };
  if (laying.labor_hours_per_unit !== null) {
    patch.laborHours = String(laborHoursForQuantity(laying.labor_hours_per_unit, readLineQuantity(item)).hours);
  }
  const roleTaken = Boolean(laying.labor_role_id) && laborRoles.some((role) => role.id === laying.labor_role_id);
  if (roleTaken && laying.labor_role_id) patch.laborRoleId = laying.labor_role_id;
  patch.articleRoleNotTaken = Boolean(laying.labor_role_id) && !roleTaken;
  if (laying.default_k_fo !== null) {
    patch.kFo = String(laying.default_k_fo);
    patch.sourceMetadata = { ...metadataRecord(item.sourceMetadata), k_fo_manual: true };
  }
  if (laying.default_k_mo !== null) patch.kMo = String(laying.default_k_mo);
  return patch;
}

export type LayingField = "labor_role_id" | "labor_hours_per_unit" | "default_k_fo" | "default_k_mo";

/** Reapplying individual suggestions never unlinks an unselected unit time
 * or changes the origin of a coefficient left on the kit. */
export function selectedLayingValues(
  item: AssemblyDraftItem,
  defaults: ArticleLayingValues,
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id">>,
  selected: ReadonlySet<LayingField>,
) {
  const patch = copyLayingValues(item, {
    labor_role_id: selected.has("labor_role_id") ? defaults.labor_role_id : null,
    labor_hours_per_unit: selected.has("labor_hours_per_unit") ? defaults.labor_hours_per_unit : null,
    default_k_fo: selected.has("default_k_fo") ? defaults.default_k_fo : null,
    default_k_mo: selected.has("default_k_mo") ? defaults.default_k_mo : null,
  }, laborRoles);
  if (!selected.has("labor_hours_per_unit") || defaults.labor_hours_per_unit === null) delete patch.laborHoursPerUnit;
  if (!selected.has("labor_role_id")) delete patch.articleRoleNotTaken;
  return patch;
}

type LinkLists = {
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id">>;
  supplyTypes: ReadonlyArray<Pick<EstimateAssemblySupplyType, "id">>;
};

/**
 * A catalogue suggestion picked for the line: linked to its article, with the article's laying values and its
 * supply family, which sets the line's K FO in an estimate. A family outside the editor's list is not taken.
 */
export function linkToCatalogueItem(
  item: AssemblyDraftItem,
  suggestion: AssemblyEditorArticle,
  { laborRoles, supplyTypes }: LinkLists
): Partial<AssemblyDraftItem> {
  const family = typeof suggestion.supply_type_id === "string" ? suggestion.supply_type_id : null;
  return {
    ...linkToArticle(item, toLinkedArticle(suggestion)),
    ...copyLayingValues(item, readArticleLayingValues(suggestion), laborRoles),
    ...(family && supplyTypes.some((type) => type.id === family) && { supplyTypeId: family }),
  };
}

/** A new line linked to the article, at quantity 1: its designation, unit, reference price, laying values and family. */
export function toArticleLine(article: AssemblyEditorArticle, sequence: number, lists: LinkLists): AssemblyDraftItem {
  const empty = { ...createEmptyItem(sequence), key: `article-${article.id}-${Date.now()}-${sequence}` };
  return { ...empty, ...linkToCatalogueItem(empty, article, lists) };
}

/** The empty line a new ouvrage opens with, untouched: articles added at once take its place. */
export function isBlankItem(item: AssemblyDraftItem) {
  return (
    item.title.trim() === "" &&
    item.productId === null &&
    item.unit.trim() === "" &&
    item.laborRoleId === "" &&
    item.supplyTypeId === "" &&
    readFiniteNumber(item.kFo, 1) === 1 &&
    readFiniteNumber(item.kMo, 1) === 1 &&
    readFiniteNumber(item.unitCostEuros, 0) === 0 &&
    readFiniteNumber(item.laborHours, 0) === 0
  );
}

export function roundedArticleHoursNote(item: AssemblyDraftItem) {
  if (item.productId === null || item.laborHoursPerUnit === null) return null;
  return roundedLaborHoursNote(item.laborHoursPerUnit, readLineQuantity(item));
}

/** A draft line as the « sans prix de référence » count and the « à choisir » mark read it. */
export function toCountedLine(item: AssemblyDraftItem) {
  return {
    linked_article: item.linkedArticle,
    product_id: item.productId,
    unit_cost_ht_cents: Math.round(Math.max(readFiniteNumber(item.unitCostEuros, 0), 0) * 100),
    source_metadata: item.sourceMetadata,
  };
}

export function metadataRecord(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? {};
}

export function withoutLineHoursPerUnit(value: unknown) {
  const record = metadataRecord(value);
  if (!(LINE_HOURS_PER_UNIT_KEY in record)) return value;
  const rest = { ...record };
  delete rest[LINE_HOURS_PER_UNIT_KEY];
  return rest;
}

/** « Délier »: a free line that keeps the values it had. */
export const UNLINKED: Partial<AssemblyDraftItem> = { productId: null, linkedArticle: null, laborHoursPerUnit: null, articleRoleNotTaken: false };

export function toDraftMembers(
  initialValue: EstimateAssemblyDetail | null | undefined
): AssemblyDraftMember[] {
  return (initialValue?.members ?? []).map((member, index) => ({
    key: `${member.id}-${index}`,
    childAssemblyId: member.child_assembly_id,
    quantity: String(member.quantity),
  }));
}


export function readFiniteNumber(value: string, fallback: number) {
  const normalized = value.trim().replace(",", ".");
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}


export function formatHourlyRate(cents: number) {
  return `${formatEUR(cents)}/h`;
}

// A draft input may temporarily exceed the decimal bounds while the user is editing it.
export function draftCost(calculate: () => number) {
  try {
    return calculate();
  } catch (error) {
    if (error instanceof EstimateV3Error || error instanceof RangeError) return Number.NaN;
    throw error;
  }
}

export function formatDraftCost(cents: number) {
  return Number.isSafeInteger(cents) ? formatEUR(cents) : "Hors limite";
}

/** Lines an ouvrage holds at most. */
export const MAX_ASSEMBLY_LINES = 50;
