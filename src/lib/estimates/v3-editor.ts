import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import { multiplyToStoredEstimateNumeric } from "@/lib/estimates/stored-item-numeric";
/**
 * Lot 2, sous-lot 2.6 - éditeur v3 côté client (conception D4, D5, D7 à D9, D11, §4 ;
 * docs/testing/estimate-engine-v3-2.6.md §1.4 et §9.4).
 *
 * Module pur, sans React ni Supabase, chargeable par le navigateur. Aucun montant n'est calculé
 * ici : la grille et le pied lisent l'aperçu du moteur pur de 2.4 que `useEstimateV3Settings`
 * calcule avec les mêmes entrées que le serveur (`buildEstimateV3PreviewInput`), ou, sur une version émise, ses
 * montants figés (`readFrozenEstimateV3Preview`). L'aperçu ne part
 * jamais comme total : le serveur recalcule chaque écriture (2.5). Les charges de ligne v3 ne
 * portent que des saisies (D4, D12).
 */
import { formatEstimateV3TaxRate } from "./v3-tax-policy";
export { formatEstimateV3TaxRate };
import type { CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";
import { computeEstimateV3NetMarginBp } from "@/lib/estimates/engine-v3";
import {
  buildEstimateItemInsertPayload,
  buildEstimateItemUpdatePayload,
  type EditorEstimateItem,
  type EstimateItem,
  type EstimateItemInsertPayload,
  type EstimateItemUpdatePayload,
  type EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import type { EstimateLineMargin } from "@/lib/estimates/line-margin";
import type { EstimateOfferChoiceInput } from "@/lib/estimates/offer-choice";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";
import { areSupplierUnitsCompatible } from "@/lib/estimates/supplier-offer-units";
import { ESTIMATE_V3_STATUS_DOCUMENT_LABELS } from "@/lib/estimates/v3-document-presentation";
import type { EstimateV3ShownBreakdown, EstimateV3ShownLine } from "@/lib/estimates/v3-frozen-amounts";
import {
  ESTIMATE_LINE_PRICING_STATUSES,
  MEASUREMENT_UNITS,
  normalizeMeasurementUnit,
  type EstimateLinePricingStatus,
} from "@/lib/units/normalize";

/** Lignes du moteur v3 par identifiant (minuscules, comme le départage D13). */
export type EstimateV3LineIndex = ReadonlyMap<string, EstimateV3ShownLine>;

export type EstimateV3GridModel = {
  reverseCharge?: boolean;
  /** Lignes calculées par le moteur pur pour l'aperçu courant (vide si l'aperçu est refusé). */
  lines: EstimateV3LineIndex;
  allowedTaxRatesBp: readonly number[];
  /**
   * TI-682, lot C, PR 4: the written reserve of a « Non chiffrée » line. `canDeclare`: a tenant administrator who may
   * write this draft; `save` writes it through the administration route (null withdraws it). Absent: read only.
   */
  offerReserve?: {
    canDeclare: boolean;
    save: (itemId: string, choice: EstimateOfferChoiceInput | null) => Promise<void>;
    /** PR 5: what « Établie sur » of a provisional quantity starts from (the takeoff line's note), or null. */
    suggestEstablishedOn?: (itemId: string) => Promise<string | null>;
  };
  /** Coefficient de vente FO de l'aperçu courant, pour le détail du coût de fourniture d'une ligne (TI-541). */
  saleCoefficientFo?: string | null;
  /** Version émise : les lignes portent ses montants figés ; une ligne absente est indisponible, pas en création. */
  isFrozen?: boolean;
  /** Issued version whose frozen amounts could not be read: every amount of the grid reads « - ». */
  amountsUnavailable?: boolean;
};

const EMPTY_LINES: EstimateV3LineIndex = new Map();

/** Totaux d'heures et projections : dérivés en v3, jamais écrits par l'éditeur (D4, D12). */
const V3_DERIVED_ITEM_KEYS = [
  "h_mo",
  "h_mo_atelier",
  "h_mo_chantier",
  "pu_ht_cents",
  "line_total_ht_cents",
  "line_tax_cents",
  "line_total_ttc_cents",
] as const;

/** Colonnes de saisie d'une ligne v3 (même liste que `V3_ITEM_INPUT_KEYS`, 2.5). */
const V3_INPUT_ITEM_KEYS = [
  "k_fo_manual",
  "unit_code",
  "fo_price_origin",
  "pricing_status",
  "h_mo_per_unit",
  "h_mo_atelier_per_unit",
  "h_mo_chantier_per_unit",
  "status_reason",
  "imposed_pu_ht_cents",
] as const;

/** Libellés de la grille (contrat d'écran §4.2) ; le référentiel garde ses libellés d'import. */
export const ESTIMATE_V3_PRICING_STATUS_OPTIONS: ReadonlyArray<{ value: EstimateLinePricingStatus; label: string }> =
  ESTIMATE_LINE_PRICING_STATUSES.map((value) => ({ value, label: ESTIMATE_V3_STATUS_DOCUMENT_LABELS[value] }));

function readRecord(source: object, key: string): unknown {
  return (source as Record<string, unknown>)[key];
}

/** Statut de ligne de la grille : une valeur hors domaine n'est jamais proposée comme choix. */
export function isEstimateV3PricingStatus(value: unknown): value is EstimateLinePricingStatus {
  return typeof value === "string" && (ESTIMATE_LINE_PRICING_STATUSES as readonly string[]).includes(value);
}

/** Index des lignes calculées par le moteur pur (aperçu de `useEstimateV3Settings`). */
export function indexEstimateV3Lines(breakdown: EstimateV3ShownBreakdown | null | undefined): EstimateV3LineIndex {
  if (!breakdown) return EMPTY_LINES;
  const index = new Map<string, EstimateV3ShownLine>();
  for (const line of breakdown.lines) index.set(line.id, line);
  return index;
}

/** Ligne calculée d'un élément de la grille, ou nulle (section, ligne en cours de création). */
export function findEstimateV3Line(index: EstimateV3LineIndex, itemId: string): EstimateV3ShownLine | null {
  return index.get(itemId.toLowerCase()) ?? null;
}

function toHours(value: string | null): number | null {
  if (value === null) return null;
  const hours = Number(value);
  return Number.isFinite(hours) ? hours : null;
}

/** Lines of an issued version whose frozen amounts could not be read: the stored columns may predate the issue. */
export function withoutEstimateV3Amounts(items: EditorEstimateItem[]): EditorEstimateItem[] {
  return items.map((item) => ({
    ...item,
    pu_ht_cents: null,
    line_total_ht_cents: null,
    line_tax_cents: null,
    line_total_ttc_cents: null,
    snapshot_fo_ht_cents: null,
    snapshot_mo_ht_cents: null,
    snapshot_mo_atelier_ht_cents: null,
    snapshot_mo_chantier_ht_cents: null,
  }));
}

/** One projection per open document: unchanged lines keep the object displayed last time. */
export function createEstimateV3Projection() {
  let previous: { items: EditorEstimateItem[]; displayed: EditorEstimateItem[] } | undefined;
  return (items: EditorEstimateItem[], index: EstimateV3LineIndex) => {
    const displayed = applyEstimateV3PreviewToItems(items, index, previous);
    previous = displayed === items ? undefined : { items, displayed };
    return displayed;
  };
}

/**
 * Lignes affichées : PU publié (nul pour une ligne non chiffrée), net, TVA et TTC de ligne, parts
 * FO/MO nettes et heures dérivées, tels que le moteur les rend. Les colonnes gardent leur sens
 * historique (D7) : le net de ligne reste dans `line_total_ht_cents` (les sections et le pied de la
 * grille somment des nets, Σ = HT) ; le brut affiché au PT vient de l'aperçu. Ces lignes ne sont
 * qu'affichées : l'état de l'éditeur et les écritures gardent les saisies.
 */
function applyEstimateV3PreviewToItems(
  items: EditorEstimateItem[],
  index: EstimateV3LineIndex,
  previous: { items: EditorEstimateItem[]; displayed: EditorEstimateItem[] } | undefined
): EditorEstimateItem[] {
  if (index.size === 0) return items;
  let projectedItems = items;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const line = findEstimateV3Line(index, item.id);
    if (!line) continue;
    const hMo = toHours(line.h_mo);
    const hMoAtelier = toHours(line.h_mo_atelier);
    const hMoChantier = toHours(line.h_mo_chantier);
    // In a draft the persisted FO/MO snapshots are null. Reuse the
    // projection only for the same immutable input row and equal derived fields.
    const candidate = previous?.items[i] === item ? previous.displayed[i] : item;
    if (candidate.pu_ht_cents === line.pu_ht_cents && candidate.line_total_ht_cents === line.line_total_ht_cents &&
      candidate.line_tax_cents === line.line_tax_cents && candidate.line_total_ttc_cents === line.line_total_ttc_cents &&
      candidate.snapshot_fo_ht_cents === line.snapshot_fo_ht_cents && candidate.snapshot_mo_ht_cents === line.snapshot_mo_ht_cents &&
      candidate.snapshot_mo_atelier_ht_cents === line.snapshot_mo_atelier_ht_cents && candidate.snapshot_mo_chantier_ht_cents === line.snapshot_mo_chantier_ht_cents &&
      candidate.h_mo === hMo && candidate.h_mo_atelier === hMoAtelier && candidate.h_mo_chantier === hMoChantier) {
      if (candidate !== item) {
        if (projectedItems === items) projectedItems = items.slice();
        projectedItems[i] = candidate;
      }
      continue;
    }
    if (projectedItems === items) projectedItems = items.slice();
    projectedItems[i] = {
      ...item,
      pu_ht_cents: line.pu_ht_cents,
      line_total_ht_cents: line.line_total_ht_cents,
      line_tax_cents: line.line_tax_cents,
      line_total_ttc_cents: line.line_total_ttc_cents,
      snapshot_fo_ht_cents: line.snapshot_fo_ht_cents,
      snapshot_mo_ht_cents: line.snapshot_mo_ht_cents,
      snapshot_mo_atelier_ht_cents: line.snapshot_mo_atelier_ht_cents,
      snapshot_mo_chantier_ht_cents: line.snapshot_mo_chantier_ht_cents,
      h_mo: hMo,
      h_mo_atelier: hMoAtelier,
      h_mo_chantier: hMoChantier,
    } as EditorEstimateItem;
  }
  return projectedItems;
}

function withoutDerivedKeys(payload: EstimateItemUpdatePayload): EstimateItemUpdatePayload {
  const next: Record<string, unknown> = { ...payload };
  for (const key of V3_DERIVED_ITEM_KEYS) delete next[key];
  return next as EstimateItemUpdatePayload;
}

function pickV3InputFields(item: EstimateItem): Partial<EstimateItemUpdatePayload> {
  const picked: Record<string, unknown> = {};
  for (const key of V3_INPUT_ITEM_KEYS) {
    if (key === "k_fo_manual" && readRecord(item, key) == null) continue;
    if (key in item) picked[key] = readRecord(item, key) ?? null;
  }
  if (picked.pricing_status === null) delete picked.pricing_status;
  return picked as Partial<EstimateItemUpdatePayload>;
}

/**
 * Charge d'une ligne v3 pour l'écrivain de lot (2.5) : saisies seulement (unité du référentiel,
 * statut, heures par unité), jamais `h_mo` ni une projection (D4, D12). Une section garde la
 * charge historique (titre, AID).
 */
export function buildEstimateV3ItemUpdatePayload(item: EstimateItem): EstimateItemUpdatePayload {
  const payload = buildEstimateItemUpdatePayload(item);
  if (item.item_type !== "line") return payload;
  return { ...withoutDerivedKeys(payload), ...pickV3InputFields(item) };
}

/**
 * Référence de synchronisation d'une ligne relue : charge historique plus les saisies v3 que la
 * ligne porte. Ces clés de plus ne changent rien en v1 (une charge v1 n'en porte aucune, la
 * comparaison ne lit que les clés de la charge) ; en v3 elles évitent qu'une saisie inchangée
 * repasse pour une modification.
 */
export function buildEditorItemSyncBaseline(item: EstimateItem): EstimateItemUpdatePayload {
  const payload = buildEstimateItemUpdatePayload(item);
  return item.item_type === "line" ? { ...payload, ...pickV3InputFields(item) } : payload;
}

/** Charge mise en file vers l'écriture de lot : une v3 n'envoie aucune valeur dérivée. */
export function toEstimateV3ItemWrite(payload: EstimateItemUpdatePayload): EstimateItemUpdatePayload {
  return withoutDerivedKeys(payload);
}

/**
 * Charge de recréation d'une ligne v3 (annulation d'une suppression, rétablissement d'un ajout ; revue de 2.6,
 * F26-21) : la charge historique sans heures totales ni projection, plus les saisies v3 de la ligne (unité du
 * référentiel, statut, heures par unité). La charge historique enverrait `h_mo` (refusé dès qu'il n'est pas nul,
 * `ESTIMATE_V3_LABOR_HOURS_PER_UNIT_REQUIRED`) et perdrait `unit_code`, le statut et les heures par unité.
 */
export function buildEstimateV3ItemInsertPayload(
  versionId: string,
  item: EstimateItem,
  overrides?: Parameters<typeof buildEstimateItemInsertPayload>[2]
): EstimateItemInsertPayload {
  const payload = buildEstimateItemInsertPayload(versionId, item, overrides);
  if (item.item_type !== "line") return payload;
  const next: Record<string, unknown> = { ...payload, ...pickV3InputFields(item) };
  if (item.k_fo_manual == null) {
    next.k_fo = multiplyToStoredEstimateNumeric(item.k_fo ?? 1, item.fo_provision ?? 1, 6);
    next.k_fo_manual = true;
  }
  for (const key of V3_DERIVED_ITEM_KEYS) delete next[key];
  return next as EstimateItemInsertPayload;
}

/* ---------- Colonnes « Deboursé sec », « Marge € », « Marque % » (revue de 2.6, F26-24) ---------- */

const NO_MARGIN: EstimateLineMargin = { costCents: 0, saleCents: 0, marginCents: 0, markupRatio: null };

/**
 * Sous-détail d'une ligne v3 lu dans le moteur, jamais recalculé par la formule v1 : déboursé sec =
 * `cost_ht_cents`, vente = brut `gross_ht_cents` (avant la remise et l'arrondi commercial du pied, comme le dit
 * l'aide de la colonne), marge = brut − déboursé, marque = marge / brut (nulle sans brut). Une ligne non chiffrée
 * a un brut et un déboursé nuls ; une ligne encore inconnue du moteur (en création) n'affiche rien.
 * Sur une version émise, nul (indisponible) si ses montants figés ou le déboursé de la ligne sont inconnus.
 */
export function readEstimateV3LineMargin(line: EstimateV3ShownLine | null, isFrozen = false): EstimateLineMargin | null {
  if (!line) return isFrozen ? null : NO_MARGIN;
  if (line.cost_ht_cents === null) return null;
  const marginCents = line.gross_ht_cents - line.cost_ht_cents;
  return {
    costCents: line.cost_ht_cents,
    saleCents: line.gross_ht_cents,
    marginCents,
    markupRatio: line.gross_ht_cents > 0 ? marginCents / line.gross_ht_cents : null,
  };
}

/* ---------- Conversion ligne ↔ section (lot 3.2, entrée 1, D-b) ---------- */

/**
 * La route directe (`PATCH /items`) ne recalcule rien : elle refuse toujours la conversion d'une v3 par ce message
 * (`ESTIMATE_V3_ITEM_CONVERSION_UNAVAILABLE`), qui renvoie au lot de l'écrivain v3 que l'éditeur envoie.
 */
export const ESTIMATE_V3_ITEM_CONVERSION_REASON =
  "Sur un devis au moteur de calcul 3, la conversion ligne ↔ section passe par un lot (POST /batch) qui supprime l’élément puis le recrée à la même place.";

/** Ce que la confirmation dit avant d'envoyer le lot (la conversion change l'identifiant de l'élément). */
export const ESTIMATE_V3_LINE_TO_SECTION_NOTICE =
  "Chaque ligne est recréée en section vide à sa place : prix, quantité, unité, statut et heures ne sont pas gardés, " +
  "ni ce qui est rattaché à la ligne (métré, justificatifs, détail d’import).";
export const ESTIMATE_V3_SECTION_TO_LINE_NOTICE =
  "La section est recréée en ligne à sa place, en fourniture seule, à Q 1 et PR FO 0, sans unité : saisissez-la avant " +
  "le gel. Ce qui est rattaché à la section n’est pas gardé.";

/** Deux opérations par élément, dans la limite d'un lot (`ESTIMATE_BATCH_MAX_OPERATIONS`, 1 000). */
const ESTIMATE_V3_CONVERSION_MAX_ITEMS = 500;

export type EstimateV3ItemConversionTarget = "section" | "line";

export type EstimateV3ItemConversionOperation =
  | { op: "delete"; id: string }
  | { op: "create"; data: EstimateItemInsertPayload };

/**
 * Conversion d'une v3 en un seul lot atomique : chaque élément est supprimé puis recréé à la même place (même
 * parent, position, titre, AID et source), avec un nouvel identifiant : ce qui est rattaché à l'ancien (métré,
 * justificatifs, `source_metadata`) ne suit pas. Règles v1 transposées : une ligne devenue section ne garde ni
 * prix, ni quantité, ni unité, ni statut, ni heures ; seule une section vide, sous une section, devient une ligne, en
 * fourniture seule, Q 1, PR FO 0 et sans unité (à saisir avant le gel). Le serveur vérifie la profondeur.
 */
export function planEstimateV3ItemConversion(
  versionId: string,
  items: readonly EstimateItem[],
  itemIds: readonly string[],
  target: EstimateV3ItemConversionTarget
): { ok: true; operations: EstimateV3ItemConversionOperation[] } | { ok: false; message: string } {
  const itemById = new Map(items.map((item) => [item.id, item]));
  const operations: EstimateV3ItemConversionOperation[] = [];
  const ids = new Set(itemIds);
  if (ids.size > ESTIMATE_V3_CONVERSION_MAX_ITEMS) {
    return { ok: false, message: `Convertissez au plus ${ESTIMATE_V3_CONVERSION_MAX_ITEMS} éléments à la fois.` };
  }
  for (const id of ids) {
    const item = itemById.get(id);
    if (!item) return { ok: false, message: "Élément introuvable." };
    if (item.item_type === target) {
      return { ok: false, message: target === "section" ? "L’élément est déjà une section." : "L’élément est déjà une ligne." };
    }
    if (id.startsWith("tmp:")) return { ok: false, message: "L’élément est en cours d’enregistrement : réessayez dans un instant." };
    if (target === "line" && items.some((child) => child.parent_id === id)) {
      return { ok: false, message: "La section contient des lignes ou des sous-sections." };
    }
    if (target === "line" && !item.parent_id) return { ok: false, message: "Une ligne doit être ajoutée sous une section." };
    const placement = { version_id: versionId, parent_id: item.parent_id ?? null, position: item.position, title: item.title,
      aid: item.aid ?? null, source_provider: item.source_provider, source_file_name: item.source_file_name,
      source_page: item.source_page };
    operations.push({ op: "delete", id }, { op: "create", data: target === "section"
      ? { ...placement, item_type: "section" }
      : { ...placement, item_type: "line", quantity: 1, unit_price_ht_cents: 0, unit_code: null } });
  }
  return operations.length > 0 ? { ok: true, operations } : { ok: false, message: "Aucun élément à convertir." };
}

/* ---------- Association d'un article (revue de 2.6, F26-26, même contrat que F26-20) ---------- */

/** Libellé du refus, celui de la comparaison fournisseurs et de la suggestion du catalogue. */
export const ESTIMATE_V3_UNIT_MISMATCH_LABEL = "Unité différente du devis";

/**
 * Une suggestion du catalogue juge son prix (offre, ou prix de référence de l'article) dans l'unité de la ligne v3
 * (`unit_code`), jamais dans `description` (vide sur une ligne faite par la grille) : refus nommé quand ce prix
 * porte sur une autre unité. Sans unité de ligne, rien n'est refusé (même règle que la saisie de la désignation).
 */
export function resolveEstimateV3SuggestionUnitRefusal(
  suggestion: CataloguePriceSuggestion,
  unitCode: string | null | undefined
): string | null {
  const linePrice = alternativePriceForLineUnit(suggestion, unitCode);
  if (areSupplierUnitsCompatible(unitCode, linePrice.unit)) return null;
  return `${ESTIMATE_V3_UNIT_MISMATCH_LABEL} : offre en ${linePrice.unit?.trim() ?? ""}, ligne en ${unitCode?.trim() ?? ""}.`;
}

export type EstimateV3ArticleAssociation =
  | {
      ok: true;
      patch: Pick<EstimateItemUpdatePayload, "product_id" | "title" | "unit_price_ht_cents" | "selected_supplier_price_id">;
    }
  | { ok: false; message: string };

/**
 * « Associer ou remplacer l'article » sur une ligne v3 : l'article donne la désignation, le PR FO (prix de l'offre
 * dans `unit_code`, conversion d'achat de 2.9 comprise) et l'offre ; l'unité reste celle du référentiel, choisie
 * dans la cellule « U » ; `description` n'est jamais écrite. Une offre dans une autre unité est refusée.
 */
export function resolveEstimateV3ArticleAssociation(
  suggestion: CataloguePriceSuggestion,
  unitCode: string | null | undefined
): EstimateV3ArticleAssociation {
  const refusal = resolveEstimateV3SuggestionUnitRefusal(suggestion, unitCode);
  if (refusal) return { ok: false, message: refusal };
  const designation = suggestion.product_designation.trim();
  return {
    ok: true,
    patch: {
      product_id: suggestion.product_id,
      title: designation || "Nouvelle ligne",
      unit_price_ht_cents: alternativePriceForLineUnit(suggestion, unitCode).priceCents,
      selected_supplier_price_id: suggestion.supplier_price_id,
    },
  };
}

/* ---------- Unités (référentiel, D9) ---------- */

const UNIT_BY_CODE = new Map(MEASUREMENT_UNITS.filter((unit) => unit.active).map((unit) => [unit.code, unit]));

/** « ml — mètre linéaire » (contrat d'écran §4.2) ; vide sans unité. */
export function formatEstimateV3UnitLabel(unitCode: string | null | undefined): string {
  if (!unitCode) return "";
  const unit = UNIT_BY_CODE.get(unitCode);
  return unit ? `${unit.code} — ${unit.label.toLocaleLowerCase("fr-FR")}` : unitCode;
}

export type EstimateV3UnitInputResolution =
  | { kind: "unchanged" }
  | { kind: "unit"; unitCode: string | null }
  | { kind: "invalid"; message: string };

/**
 * Saisie de la cellule « U » : un alias unique du référentiel (« ML » → ml), le libellé affiché
 * (inchangé) ou vide (unité retirée, brouillon admis). Une saisie inconnue, ou qui désigne un
 * statut (« HL », « PM »), est refusée par un message : jamais d'unité devinée ni de texte libre.
 */
export function resolveEstimateV3UnitInput(raw: string, currentUnitCode: string | null | undefined): EstimateV3UnitInputResolution {
  const text = raw.trim();
  if (text === formatEstimateV3UnitLabel(currentUnitCode).trim()) return { kind: "unchanged" };
  if (text.length === 0) return { kind: "unit", unitCode: null };
  const displayed = MEASUREMENT_UNITS.find((unit) => formatEstimateV3UnitLabel(unit.code) === text);
  if (displayed) return { kind: "unit", unitCode: displayed.code };
  const resolution = normalizeMeasurementUnit(text);
  if (resolution.unitCode) return { kind: "unit", unitCode: resolution.unitCode };
  if (resolution.pricingStatus) {
    return { kind: "invalid", message: `« ${text} » est un statut de ligne, pas une unité : choisissez-le dans la colonne Statut.` };
  }
  return { kind: "invalid", message: `Unité inconnue du référentiel : « ${text} ».` };
}

/**
 * Lot 2, sous-lot 2.6b (A15) : unité proposée par une règle de suggestion sur une v3, résolue dans le référentiel
 * (`unit_code`, jamais `description`) ; une unité inconnue ou un statut est refusé par son message.
 */
export function resolveEstimateV3RuleUnit(raw: string): { ok: true; unitCode: string | null } | { ok: false; message: string } {
  const resolution = resolveEstimateV3UnitInput(raw, null);
  if (resolution.kind === "invalid") return { ok: false, message: resolution.message };
  return { ok: true, unitCode: resolution.kind === "unit" ? resolution.unitCode : null };
}

/**
 * Lot 2, sous-lot 2.6b (A15, revue) : ce que l'unité d'une règle de suggestion écrit sur une ligne. v1 :
 * `description`, inchangé. v3 : `unit_code` du référentiel et seulement sur une ligne sans unité, une règle ne
 * remplaçant jamais une unité choisie (comme en lot, `bulk-suggest.ts`) ; une unité inconnue est refusée par son nom.
 */
export function resolveEstimateRuleUnitPatch(
  rawUnit: string | null | undefined,
  line: Pick<EstimateItem, "unit_code">,
  v3: boolean
): { ok: true; patch: { description?: string; unit_code?: string } } | { ok: false; message: string } {
  const unit = rawUnit?.trim();
  if (!unit) return { ok: true, patch: {} };
  if (!v3) return { ok: true, patch: { description: unit } };
  if (line.unit_code) return { ok: true, patch: {} };
  const resolution = resolveEstimateV3RuleUnit(unit);
  if (!resolution.ok) return resolution;
  return { ok: true, patch: resolution.unitCode ? { unit_code: resolution.unitCode } : {} };
}

/** Fiche article d'une ligne : unité affichée et refus d'une offre (v3 : `unit_code` ; v1 : saisie ou description). */
export function resolveEstimateArticleSheetUnit(
  v3: boolean,
  item: Pick<EstimateItem, "unit_code" | "description">,
  unitDraft: string | undefined
): { lineUnit: string | null; suggestionRefusal?: (suggestion: CataloguePriceSuggestion) => string | null } {
  const lineUnit = estimateLineUnit(item, v3 ? 3 : 1);
  if (!v3) return { lineUnit: unitDraft ?? lineUnit };
  return {
    lineUnit,
    suggestionRefusal: (suggestion) => resolveEstimateV3SuggestionUnitRefusal(suggestion, lineUnit),
  };
}

/**
 * Lot 2, sous-lot 2.6b (revue) : ligne de la liste mobile d'une v3. Une ligne non chiffrée affiche son statut ; une
 * ligne chiffrée, son unité du référentiel ou « sans unité » (que le gel refuse), jamais l'unité « u » d'une v1.
 */
export function resolveEstimateV3MobileLineMeta(item: Pick<EstimateItem, "pricing_status" | "unit_code">): {
  unitValue: string; metaLabel: string | null;
} {
  const status = item.pricing_status ?? "priced";
  if (status === "priced") return { unitValue: item.unit_code || "sans unité", metaLabel: null };
  const label = ESTIMATE_V3_PRICING_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
  return { unitValue: item.unit_code ?? "", metaLabel: label };
}

/* ---------- TVA (D8) ---------- */

/** Taux proposés par la cellule « TVA % » : la politique, plus le taux de la ligne s'il en sort. */
export function resolveEstimateV3TaxRateOptions(
  allowedRates: readonly number[],
  currentRateBp: number | null | undefined
): readonly number[] {
  if (typeof currentRateBp === "number" && Number.isInteger(currentRateBp) && !allowedRates.includes(currentRateBp)) {
    return [...allowedRates, currentRateBp];
  }
  return allowedRates;
}

/* ---------- Pied (D7, D8) ---------- */

export type EstimateV3SummaryView = {
  reverseCharge?: boolean;
  totalHtCents: number;
  totalTaxCents: number;
  payableTtcCents: number;
  grossHtCents: number;
  discountAppliedCents: number;
  commercialRoundingCents: number;
  taxByRate: ReadonlyArray<{ rateBp: number; baseCents: number; taxCents: number }>;
  /** Déboursé sec du moteur ; inconnu (null) pour un pied relu sur les totaux stockés. */
  costSubtotalCents: number | null;
};

/**
 * Marge de la version lue au pied de l'éditeur : HT net − déboursé sec, et la marque nette des règles
 * d'approbation (`computeEstimateV3NetMarginBp`, la même que « min_margin »). Nulle si le déboursé est inconnu.
 */
export function readEstimateV3SummaryMargin(
  summary: EstimateV3SummaryView,
): { marginCents: number; markupBp: number | null } | null {
  if (summary.costSubtotalCents === null) return null;
  return {
    marginCents: summary.totalHtCents - summary.costSubtotalCents,
    markupBp: computeEstimateV3NetMarginBp({
      total_ht_cents: summary.totalHtCents,
      cost_subtotal_cents: summary.costSubtotalCents,
    }),
  };
}

/** The three figures a narrow screen reads together (TI-855): the net HT, its tax and the TTC to pay. */
export type EstimateV3TotalsRecap = { htCents: number; taxLabel: string; taxCents: number; ttcCents: number };

export function readEstimateV3TotalsRecap(summary: EstimateV3SummaryView): EstimateV3TotalsRecap {
  return {
    htCents: summary.totalHtCents,
    // A single rate names itself; several share the plain « TVA » of their sum.
    taxLabel: summary.reverseCharge ? "TVA en autoliquidation" : summary.taxByRate.length === 1 ? `TVA ${formatEstimateV3TaxRate(summary.taxByRate[0].rateBp)} %` : "TVA",
    taxCents: summary.totalTaxCents,
    ttcCents: summary.payableTtcCents,
  };
}

export function buildEstimateV3SummaryView(breakdown: EstimateV3ShownBreakdown | null): EstimateV3SummaryView | null {
  if (!breakdown) return null;
  const { totals } = breakdown;
  return {
    ...(breakdown.params.reverse_charge ? { reverseCharge: true } : {}),
    totalHtCents: totals.total_ht_cents,
    totalTaxCents: totals.total_tax_cents,
    payableTtcCents: totals.total_ttc_cents,
    grossHtCents: totals.gross_ht_cents,
    discountAppliedCents: totals.discount_applied_cents,
    commercialRoundingCents: totals.commercial_rounding_cents,
    taxByRate: totals.tax_breakdown.map((row) => ({ rateBp: row.rate_bp, baseCents: row.base_cents, taxCents: row.tax_cents })),
    costSubtotalCents: totals.cost_subtotal_cents,
  };
}

/**
 * Pied d'un brouillon v3 relu sans recalcul (fiche, impression) : totaux stockés de la version et,
 * par taux, la somme des nets et des TVA de ligne stockés des lignes chiffrées (contrôlés à chaque
 * sauvegarde par `estimate_v3_assert_draft`, D12).
 */
export function readStoredEstimateV3DraftSummary(
  version: Pick<EstimateVersionRow, "total_ht_cents" | "total_tax_cents" | "total_ttc_cents" | "gross_ht_cents" | "discount_applied_cents" | "commercial_rounding_cents" | "contractor_role">,
  items: ReadonlyArray<Pick<EstimateItem, "item_type" | "pricing_status" | "tax_rate_bp" | "line_total_ht_cents" | "line_tax_cents">>
): EstimateV3SummaryView {
  const byRate = new Map<number, { baseCents: number; taxCents: number }>();
  for (const item of items) {
    if (item.item_type !== "line" || (item.pricing_status ?? "priced") !== "priced" || item.tax_rate_bp === null) continue;
    const entry = byRate.get(item.tax_rate_bp) ?? { baseCents: 0, taxCents: 0 };
    entry.baseCents += item.line_total_ht_cents ?? 0;
    entry.taxCents += item.line_tax_cents ?? 0;
    byRate.set(item.tax_rate_bp, entry);
  }
  return {
    ...(version.contractor_role === "subcontractor" ? { reverseCharge: true } : {}),
    totalHtCents: version.total_ht_cents ?? 0,
    totalTaxCents: version.total_tax_cents ?? 0,
    payableTtcCents: version.total_ttc_cents ?? 0,
    grossHtCents: version.gross_ht_cents ?? 0,
    discountAppliedCents: version.discount_applied_cents ?? 0,
    commercialRoundingCents: version.commercial_rounding_cents ?? 0,
    taxByRate: [...byRate.entries()].sort(([left], [right]) => right - left)
      .map(([rateBp, entry]) => ({ rateBp, ...entry })),
    costSubtotalCents: null,
  };
}
