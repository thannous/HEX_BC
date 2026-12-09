/**
 * Proposer les prix d'un brouillon (TI-808, docs/metier/reprise-des-prix.md#proposer-les-prix-dun-brouillon) :
 * rapprochement des lignes sans prix avec les sources existantes, puis plan d'écriture des seuls prix confirmés.
 * Pur : l'appelant lit le brouillon, le catalogue et les devis précédents dans l'entreprise active, et calcule le PU
 * de chaque proposition par le moteur de la version.
 *
 * Règles d'argent : un prix est en centimes entiers dans l'unité de la ligne (la conversion d'une offre passe par
 * `alternativePriceForLineUnit`, jamais d'autre unité) ; une ligne qui a déjà un prix, une offre ou une origine FO
 * n'est jamais proposée ni écrite ; seule une proposition recalculée à l'identique au moment d'écrire est écrite.
 */
import type { CataloguePriceSuggestion, SupplierAlternative } from "@/lib/estimates/catalogue-suggestions";
import { readFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { matchPriceReuseLines } from "@/lib/estimates/price-reuse-matching";
import { hasPriceReuseInput } from "@/lib/estimates/price-reuse-plan";
import type { SupplierOfferConditions } from "@/lib/estimates/supplier-offer-conditions";
import { supplierOfferIneligibility } from "@/lib/estimates/supplier-offer-eligibility";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";
import { isSupplierAlternativeCurrencyCompatible } from "@/lib/estimates/supplier-preselection";
import { measurementUnitToken, normalizeMeasurementUnit } from "@/lib/units/normalize";

export const PRICE_PROPOSAL_SOURCES = ["previous_estimate", "supplier_offer", "catalogue_reference"] as const;
export const PRICE_PROPOSAL_CONFIDENCES = ["high", "medium", "low"] as const;
export const PRICE_PROPOSAL_SCOPES = ["supply_only", "supply_and_labor", "labor_only", "unknown"] as const;
export type PriceProposalSource = (typeof PRICE_PROPOSAL_SOURCES)[number];
export type PriceProposalConfidence = (typeof PRICE_PROPOSAL_CONFIDENCES)[number];
export type PriceProposalScope = (typeof PRICE_PROPOSAL_SCOPES)[number];

/** Au plus une écriture atomique de l'écrivain v3 (même borne que la reprise des prix). */
export const PRICE_PROPOSAL_MAX_SELECTIONS = 1000;
/** Propositions gardées par ligne, la meilleure en premier. */
export const PRICE_PROPOSAL_MAX_CANDIDATES = 4;
/** Au-dessus de ce score de désignation (sans cote contraire), la confiance est moyenne. */
const MEDIUM_SCORE = 0.8;
const DAY_MS = 24 * 60 * 60 * 1000;

export type PriceProposalLine = {
  id: string;
  item_type: string;
  title: string;
  unit_code: string | null;
  quantity?: number | string | null;
  pricing_status?: string | null;
  line_nature?: string | null;
  unit_price_ht_cents: number | null;
  h_mo_per_unit: number | string | null;
  h_mo_atelier_per_unit: number | string | null;
  h_mo_chantier_per_unit: number | string | null;
  imposed_pu_ht_cents?: number | null;
  selected_supplier_price_id?: string | null;
  supply_type_id?: string | null;
  fo_price_origin?: unknown;
};

/** Saisies qu'une proposition écrit sur la ligne (mises à jour de l'écrivain de lot v3). */
export type PriceProposalData = Record<string, unknown> & { unit_price_ht_cents?: number; pricing_status?: "priced" };

export type PriceProposalCandidate = {
  /** Identifiant stable de la source : « offer:<offre> », « article:<article> » ou « estimate-line:<ligne> ». */
  proposalId: string;
  source: PriceProposalSource;
  confidence: PriceProposalConfidence;
  exact: boolean;
  score: number;
  differences: string[];
  designation: string;
  /** PR FO écrit sur la ligne, en centimes entiers dans l'unité de la ligne ; nul pour une pose seule. */
  supplyCostCents: number | null;
  hoursPerUnit: number | null;
  scope: PriceProposalScope;
  priceDate: string | null;
  isStale: boolean;
  supplierName: string | null;
  supplierReference: string | null;
  productReference: string | null;
  transportMode: "included" | "excluded" | null;
  /** Saisies écrites par l'application, hors origine FO. */
  data: PriceProposalData;
  /** Origine FO de la sélection (TI-534) : son jeton de sélection est créé à l'écriture. */
  foOrigin: { kind: "supplier" | "reference"; source_id: string; transport_mode: "included" | "excluded" | null } | null;
};

const PRICING_STATUSES = new Set(["priced", "not_priced"]);
const CONFIDENCE_RANK: Record<PriceProposalConfidence, number> = { high: 0, medium: 1, low: 2 };
const SOURCE_RANK: Record<PriceProposalSource, number> = { previous_estimate: 0, supplier_offer: 1, catalogue_reference: 2 };

/** Unité comparable : celle du référentiel (« m.l. » = ml, « Pce » = u), sinon son orthographe ; null si vide. */
export function priceProposalUnitToken(unit: string | null | undefined): string | null {
  const raw = unit?.trim();
  if (!raw) return null;
  return normalizeMeasurementUnit(raw).unitCode ?? measurementUnitToken(raw);
}

/**
 * Ligne à proposer : une ligne chiffrable (Chiffrée ou Non chiffrée) sans aucune saisie de prix, sans offre retenue ni
 * origine FO. Une ligne à 0 € avec une offre « Inclus » ou une saisie d'heures a déjà un prix choisi : elle reste la sienne.
 */
export function isLineWithoutPrice(line: PriceProposalLine): boolean {
  return line.item_type === "line" && PRICING_STATUSES.has(line.pricing_status ?? "priced") &&
    !hasPriceReuseInput(line as Parameters<typeof hasPriceReuseInput>[0]) &&
    !line.selected_supplier_price_id && readFoPriceOrigin(line.fo_price_origin) === null;
}

/** La fourniture n'est pas due sur une pose : le catalogue ne la chiffre pas. */
const acceptsSupplyPrice = (line: PriceProposalLine) => line.line_nature !== "labor_only" && line.line_nature !== "pose_only";

/** Devise d'une version ou d'une source, en code majuscule (EUR par défaut, comme l'éditeur). */
export function priceProposalCurrency(currency: string | null | undefined) {
  return (currency?.trim() || "EUR").toUpperCase();
}

/**
 * Une fourniture seule ne compte aucune pose : sur une ligne qui ne se dit pas elle-même « fourniture seule », elle
 * n'est jamais cochée d'office ni par groupe. Le chiffreur la retient ligne par ligne.
 */
export function requiresExplicitChoice(line: Pick<PriceProposalLine, "line_nature">, proposal: Pick<PriceProposalCandidate, "scope">) {
  return proposal.scope === "supply_only" && line.line_nature !== "supply_only";
}

function confidenceOf(exact: boolean, score: number, stale: boolean): PriceProposalConfidence {
  if (exact) return stale ? "medium" : "high";
  return score >= MEDIUM_SCORE && !stale ? "medium" : "low";
}

const validCents = (value: number) => Number.isSafeInteger(value) && value > 0;

function isOlderThan(date: string | null, days: number, now: number) {
  const time = date ? Date.parse(date) : Number.NaN;
  return Number.isFinite(time) && days > 0 && now - time > days * DAY_MS;
}

export function rankPriceProposalCandidates<T extends PriceProposalCandidate>(candidates: readonly T[]): T[] {
  const time = (value: string | null) => (value ? Date.parse(value) || 0 : 0);
  return [...candidates].sort((left, right) =>
    CONFIDENCE_RANK[left.confidence] - CONFIDENCE_RANK[right.confidence] || Number(right.exact) - Number(left.exact) ||
    right.score - left.score || SOURCE_RANK[left.source] - SOURCE_RANK[right.source] ||
    time(right.priceDate) - time(left.priceDate) || left.proposalId.localeCompare(right.proposalId));
}

type OfferView = CataloguePriceSuggestion | SupplierAlternative;

/**
 * Propositions du catalogue pour une ligne, à partir des suggestions que le menu de la ligne afficherait : chaque offre
 * fournisseur éligible (conditions lues par l'appelant, même contrôle que la comparaison), puis le prix de référence de
 * l'article. Une offre ou un article d'une autre unité, ou dont une cote contredit la désignation, n'est pas proposé.
 */
export function cataloguePriceProposals(input: {
  line: PriceProposalLine;
  suggestions: readonly CataloguePriceSuggestion[];
  /** Conditions de chaque offre (readSupplierOfferConditions) : une offre sans conditions lues n'est pas proposée. */
  conditions: ReadonlyMap<string, SupplierOfferConditions>;
  currency: string;
  /** Ancienneté au-delà de laquelle un prix de référence de l'article est ancien (réglage de l'entreprise). */
  stalePriceDays: number;
  now: number;
  /** Famille FO de l'article dans l'entreprise (catalogueFoTypeId), ou null. */
  supplyTypeIdOf: (suggestion: CataloguePriceSuggestion) => string | null;
}): PriceProposalCandidate[] {
  const { line } = input;
  const lineUnit = priceProposalUnitToken(line.unit_code);
  if (!lineUnit || !acceptsSupplyPrice(line)) return [];
  const products = new Map<string, CataloguePriceSuggestion>();
  for (const suggestion of input.suggestions) {
    if (suggestion.product_catalogue_status === "draft" || products.has(suggestion.product_id)) continue;
    products.set(suggestion.product_id, suggestion);
  }
  // Same deterministic comparison as the price reuse: a different DN, size or thickness excludes the article.
  const [match] = matchPriceReuseLines({
    targets: [{ id: line.id, title: line.title, unitCode: lineUnit, sectionPath: [] }],
    references: [...products.values()].map((suggestion) => ({
      id: suggestion.product_id, title: suggestion.product_designation, unitCode: lineUnit, sectionPath: [], priced: true,
      priceKey: suggestion.product_id,
    })),
  });
  const quantity = Number(line.quantity ?? 0);
  const candidates: PriceProposalCandidate[] = [];
  for (const comparison of match?.candidates ?? []) {
    const suggestion = products.get(comparison.referenceId)!;
    const shared = {
      exact: comparison.exact, score: comparison.score, differences: comparison.differences,
      designation: suggestion.product_designation, hoursPerUnit: null, scope: "supply_only" as const,
      productReference: suggestion.product_reference,
    };
    // As the line's menu writes it, without the designation: the line keeps its own wording and unit. Its FO family is
    // only filled when it has none.
    const supplyTypeId = line.supply_type_id ? null : input.supplyTypeIdOf(suggestion);
    const supplyData: PriceProposalData = { pricing_status: "priced", product_id: suggestion.product_id,
      ...(supplyTypeId ? { supply_type_id: supplyTypeId } : {}) };
    const offers = new Map<string, OfferView>();
    if (suggestion.supplier_price_id) offers.set(suggestion.supplier_price_id, suggestion);
    for (const alternative of suggestion.alternatives) {
      if (!offers.has(alternative.supplier_price_id)) offers.set(alternative.supplier_price_id, alternative);
    }
    for (const [supplierPriceId, offer] of offers) {
      const conditions = input.conditions.get(supplierPriceId);
      if (!conditions) continue;
      const refusal = supplierOfferIneligibility({ ...conditions, currency: offer.currency },
        { currency: input.currency, quantity: Number.isFinite(quantity) ? quantity : null, unit: line.unit_code });
      if (refusal) continue;
      const price = alternativePriceForLineUnit(offer, line.unit_code);
      if (priceProposalUnitToken(price.unit) !== lineUnit || !validCents(price.priceCents)) continue;
      const transportMode = offer.transport_mode ?? conditions.transport_mode ?? null;
      candidates.push({
        ...shared, proposalId: `offer:${supplierPriceId}`, source: "supplier_offer",
        confidence: confidenceOf(comparison.exact, comparison.score, offer.is_stale),
        supplyCostCents: price.priceCents, priceDate: offer.updated_at, isStale: offer.is_stale,
        supplierName: offer.supplier_name, supplierReference: offer.supplier_reference, transportMode,
        data: { ...supplyData, unit_price_ht_cents: price.priceCents, selected_supplier_price_id: supplierPriceId },
        foOrigin: { kind: "supplier", source_id: supplierPriceId, transport_mode: transportMode },
      });
    }
    // The article's own reference price, in the article's unit: no conversion exists for it.
    const referencePrice = suggestion.price_source === "reference" && isSupplierAlternativeCurrencyCompatible(suggestion, input.currency)
      ? suggestion.adjusted_unit_price_cents : 0;
    if (priceProposalUnitToken(suggestion.unit) === lineUnit && validCents(referencePrice)) {
      const stale = isOlderThan(suggestion.updated_at, input.stalePriceDays, input.now);
      const transportMode = suggestion.transport_mode ?? null;
      candidates.push({
        ...shared, proposalId: `article:${suggestion.product_id}`, source: "catalogue_reference",
        confidence: confidenceOf(comparison.exact, comparison.score, stale),
        supplyCostCents: referencePrice, priceDate: suggestion.updated_at, isStale: stale,
        supplierName: null, supplierReference: null, transportMode,
        data: { ...supplyData, unit_price_ht_cents: referencePrice, selected_supplier_price_id: null },
        foOrigin: { kind: "reference", source_id: suggestion.product_id, transport_mode: transportMode },
      });
    }
  }
  return candidates;
}

export type PreviousEstimateLine = PriceProposalLine & {
  version_id: string;
  updated_at?: string | null;
  pu_ht_cents?: number | null;
};

/** Ce que comprend le prix d'une ligne chiffrée : fourniture, pose ou les deux, d'après ses saisies. */
export function previousLineScope(line: PriceProposalLine): PriceProposalScope {
  const supply = (line.unit_price_ht_cents ?? 0) > 0;
  const labor = [line.h_mo_per_unit, line.h_mo_atelier_per_unit, line.h_mo_chantier_per_unit].some((hours) => Number(hours ?? 0) > 0);
  if (supply && labor) return "supply_and_labor";
  if (supply) return "supply_only";
  return labor ? "labor_only" : "unknown";
}

/**
 * Lignes des devis précédents qui peuvent chiffrer chaque ligne, par le rapprochement de la reprise des prix (mêmes
 * cotes et même unité). Une pose seule ne se déduit pas : elle ne prend que le prix d'une pose seule, et inversement.
 * Les saisies écrites et le PU sont calculés ensuite par l'appelant (rôles du propriétaire, moteur de la version).
 */
export function matchPreviousEstimateLines(input: {
  lines: readonly PriceProposalLine[];
  references: readonly PreviousEstimateLine[];
  priceKey: (reference: PreviousEstimateLine) => string;
}): Map<string, Array<{ reference: PreviousEstimateLine; exact: boolean; score: number; differences: string[]; severalPrices: boolean }>> {
  const byId = new Map(input.references.map((reference) => [reference.id, reference]));
  const matches = matchPriceReuseLines({
    targets: input.lines.map((line) => ({ id: line.id, title: line.title, unitCode: priceProposalUnitToken(line.unit_code), sectionPath: [] })),
    references: input.references.map((reference) => ({
      id: reference.id, title: reference.title, unitCode: priceProposalUnitToken(reference.unit_code), sectionPath: [],
      priced: reference.item_type === "line" && reference.pricing_status === "priced" &&
        hasPriceReuseInput(reference as Parameters<typeof hasPriceReuseInput>[0]),
      priceKey: input.priceKey(reference),
    })),
  });
  const lineById = new Map(input.lines.map((line) => [line.id, line]));
  return new Map(matches.map((match) => {
    const line = lineById.get(match.lineId)!;
    const severalPrices = match.notes.some((note) => note.startsWith("Plusieurs prix"));
    return [match.lineId, match.candidates.flatMap((candidate) => {
      const reference = byId.get(candidate.referenceId)!;
      if ((reference.line_nature === "pose_only") !== (line.line_nature === "pose_only")) return [];
      return [{ reference, exact: candidate.exact, score: candidate.score, differences: candidate.differences, severalPrices }];
    })];
  }));
}

export function previousEstimateConfidence(exact: boolean, score: number, severalPrices: boolean): PriceProposalConfidence {
  if (exact && !severalPrices) return "high";
  return exact || score >= MEDIUM_SCORE ? "medium" : "low";
}

export type PriceProposalSelection = {
  line_id: string;
  proposal_id: string;
  /** PR FO et PU montrés au chiffreur : un prix recalculé différent refuse l'application. */
  expected_supply_cost_cents: number | null;
  expected_pu_ht_cents: number | null;
};

export type PlannedPriceProposal = PriceProposalCandidate & { puHtCents: number | null };

export type PriceProposalPlanErrorCode =
  | "PRICE_PROPOSAL_NOT_DRAFT"
  | "PRICE_PROPOSAL_TOO_MANY"
  | "PRICE_PROPOSAL_DUPLICATE_LINE"
  | "PRICE_PROPOSAL_LINE_NOT_FOUND"
  | "PRICE_PROPOSAL_LINE_ALREADY_PRICED"
  | "PRICE_PROPOSAL_STALE"
  | "PRICE_PROPOSAL_PRICE_CHANGED"
  | "PRICE_PROPOSAL_INVALID_AMOUNT";

export class PriceProposalPlanError extends Error {
  constructor(readonly code: PriceProposalPlanErrorCode, message: string, readonly lineId: string | null = null) {
    super(message);
    this.name = "PriceProposalPlanError";
  }
}

export type PriceProposalOperation = { op: "update"; id: string; data: PriceProposalData };

/** L'écriture d'une proposition sur sa ligne : ses entrées, et l'origine FO d'une offre ou d'un article avec un jeton neuf. */
export function priceProposalOperation(lineId: string, proposal: Pick<PriceProposalCandidate, "data" | "foOrigin">,
  newSelectionId: () => string): PriceProposalOperation {
  const origin = proposal.foOrigin;
  return { op: "update", id: lineId, data: origin
    ? { ...proposal.data, fo_price_origin: { selection_id: newSelectionId(), ...origin } }
    : { ...proposal.data } };
}

/**
 * Plan d'écriture des propositions confirmées. Tout ou rien : un refus nommé et aucune écriture si la version n'est pas
 * un brouillon, si une ligne a pris un prix, si une proposition n'est plus celle recalculée ou si son prix a changé.
 */
export function planPriceProposalOperations(input: {
  status: string;
  lines: readonly PriceProposalLine[];
  selections: readonly PriceProposalSelection[];
  /** Propositions recalculées au moment d'écrire, par ligne. */
  proposals: ReadonlyMap<string, readonly PlannedPriceProposal[]>;
  /** Jeton de sélection de chaque origine FO écrite (crypto.randomUUID en production). */
  newSelectionId: () => string;
}): PriceProposalOperation[] {
  if (input.status !== "draft") {
    throw new PriceProposalPlanError("PRICE_PROPOSAL_NOT_DRAFT",
      "Ce devis n’est plus un brouillon : ses prix ne peuvent plus être modifiés. Créez un nouveau brouillon.");
  }
  if (input.selections.length > PRICE_PROPOSAL_MAX_SELECTIONS) {
    throw new PriceProposalPlanError("PRICE_PROPOSAL_TOO_MANY",
      `Une application porte sur ${PRICE_PROPOSAL_MAX_SELECTIONS} lignes au plus. Appliquez les prix en plusieurs fois.`);
  }
  const lines = new Map(input.lines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  return input.selections.map((selection) => {
    if (seen.has(selection.line_id)) {
      throw new PriceProposalPlanError("PRICE_PROPOSAL_DUPLICATE_LINE", "Une même ligne ne peut recevoir qu’un seul prix.", selection.line_id);
    }
    seen.add(selection.line_id);
    const line = lines.get(selection.line_id);
    if (!line || line.item_type !== "line") {
      throw new PriceProposalPlanError("PRICE_PROPOSAL_LINE_NOT_FOUND",
        "Une ligne choisie n’existe plus dans ce devis. Relancez la recherche des prix.", selection.line_id);
    }
    if (!isLineWithoutPrice(line)) {
      throw new PriceProposalPlanError("PRICE_PROPOSAL_LINE_ALREADY_PRICED",
        `« ${line.title} » a déjà un prix : il n’est pas remplacé. Relancez la recherche des prix.`, line.id);
    }
    const proposal = input.proposals.get(line.id)?.find((candidate) => candidate.proposalId === selection.proposal_id);
    if (!proposal) {
      throw new PriceProposalPlanError("PRICE_PROPOSAL_STALE",
        `« ${line.title} » : ce prix n’est plus proposé. Relancez la recherche des prix.`, line.id);
    }
    if (proposal.supplyCostCents !== selection.expected_supply_cost_cents || proposal.puHtCents !== selection.expected_pu_ht_cents) {
      throw new PriceProposalPlanError("PRICE_PROPOSAL_PRICE_CHANGED",
        `« ${line.title} » : le prix proposé a changé depuis la recherche. Relancez la recherche des prix.`, line.id);
    }
    const cost = proposal.data.unit_price_ht_cents;
    if (cost !== undefined && (!Number.isSafeInteger(cost) || cost < 0)) {
      throw new PriceProposalPlanError("PRICE_PROPOSAL_INVALID_AMOUNT", `« ${line.title} » : montant invalide.`, line.id);
    }
    return priceProposalOperation(line.id, proposal, input.newSelectionId);
  });
}

/**
 * Une clé d'opération déjà validée correspond-elle à cette demande ? Même jeton de recherche, mêmes lignes et, pour
 * chacune, même source (offre ou article) au même PR FO. Ni le jeton de sélection de l'origine FO, tiré au hasard, ni
 * le PU, recalculé par l'écrivain, ne sont comparés.
 */
export function priceProposalReplayMatches(input: {
  receipt: { expected_updated_at: string; operations: readonly unknown[] };
  input: { target_updated_at: string; selections: readonly PriceProposalSelection[] };
}): boolean {
  const { receipt, input: request } = input;
  if (Date.parse(receipt.expected_updated_at) !== Date.parse(request.target_updated_at)) return false;
  if (receipt.operations.length !== request.selections.length) return false;
  const selections = new Map(request.selections.map((selection) => [selection.line_id.toLowerCase(), selection]));
  const seen = new Set<string>();
  return receipt.operations.every((raw) => {
    const operation = raw as { op?: unknown; id?: unknown; data?: Record<string, unknown> | null };
    if (operation.op !== "update" || typeof operation.id !== "string") return false;
    const id = operation.id.toLowerCase();
    const selection = selections.get(id);
    if (!selection || seen.has(id)) return false;
    seen.add(id);
    const data = operation.data ?? {};
    const [kind, sourceId] = selection.proposal_id.toLowerCase().split(":");
    const offerId = typeof data.selected_supplier_price_id === "string" ? data.selected_supplier_price_id.toLowerCase() : null;
    if (kind === "offer" ? offerId !== sourceId : offerId !== null) return false;
    if (kind === "article" && String(data.product_id ?? "").toLowerCase() !== sourceId) return false;
    const cost = typeof data.unit_price_ht_cents === "number" ? data.unit_price_ht_cents : null;
    return selection.expected_supply_cost_cents === null ? !cost : cost === selection.expected_supply_cost_cents;
  });
}
