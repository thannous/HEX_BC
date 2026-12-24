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
import { referenceQuantityWarning } from "./reference-quantity";
import { estimateVersionTokenMicroseconds } from "@/lib/estimates/version-token";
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
 * Devise implicite du catalogue : un article n'a pas de colonne de devise (products.unit_price_cents) et une offre peut
 * ne pas en porter ; les versions et les offres valent EUR par défaut, et la préparation d'achat refuse tout autre devise.
 * Un prix sans devise n'est donc proposé qu'à un brouillon en EUR. Le prédicat partagé des autres écrans, qui accepte
 * une devise absente, n'est pas changé.
 */
const CATALOGUE_CURRENCY = "EUR";
const catalogueCurrency = (currency: string | null | undefined) =>
  currency?.trim() ? priceProposalCurrency(currency) : CATALOGUE_CURRENCY;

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

type ReferencePriceView = {
  reference_quantity?: number;
  unit: string | null; cents: number; currency: string | null; updatedAt: string | null;
  transportMode: "included" | "excluded" | null;
};

/**
 * The article's own reference price: the suggestion itself when it has no offer, or the reference price kept beside its
 * offers (reference_price). Products have no currency column: such a price is EUR.
 */
function referencePriceOf(suggestion: CataloguePriceSuggestion): ReferencePriceView | null {
  if (suggestion.price_source === "reference") {
    return { unit: suggestion.unit, cents: suggestion.adjusted_unit_price_cents, currency: suggestion.currency,
      reference_quantity: suggestion.reference_quantity, updatedAt: suggestion.updated_at, transportMode: suggestion.transport_mode ?? null };
  }
  const reference = suggestion.reference_price;
  return reference ? { unit: reference.unit, cents: reference.unit_price_cents, currency: null,
    reference_quantity: reference.reference_quantity, updatedAt: reference.updated_at, transportMode: reference.transport_mode ?? null } : null;
}

type UsableOffer = { supplierPriceId: string; offer: OfferView; priceCents: number; conditions: SupplierOfferConditions };

/**
 * Propositions du catalogue pour une ligne, à partir des suggestions que le menu de la ligne afficherait : chaque offre
 * fournisseur éligible (conditions lues par l'appelant, même contrôle que la comparaison), puis le prix de référence de
 * l'article, même quand ses offres sont refusées. Une offre ou un article d'une autre unité, ou dont une cote contredit
 * la désignation, n'est pas proposé. Seuls les articles qui ont un prix utilisable pour la ligne sont rapprochés : un
 * article sans prix ne prend pas la place d'un autre parmi les rapprochements retenus.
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
  /** Famille FO de l'article dans l'entreprise (articleFoTypeId), ou null. */
  supplyTypeIdOf: (suggestion: CataloguePriceSuggestion) => string | null;
}): PriceProposalCandidate[] {
  const { line } = input;
  const lineUnit = priceProposalUnitToken(line.unit_code);
  if (!lineUnit || !acceptsSupplyPrice(line)) return [];
  const quantity = Number(line.quantity ?? 0);
  const currency = priceProposalCurrency(input.currency);
  // Prices each article can give this line, before matching: an article without any is not compared.
  const usable = new Map<string, { suggestion: CataloguePriceSuggestion; offers: UsableOffer[]; reference: ReferencePriceView | null }>();
  for (const suggestion of input.suggestions) {
    if (suggestion.product_catalogue_status === "draft" || usable.has(suggestion.product_id)) continue;
    const views = new Map<string, OfferView>();
    if (suggestion.supplier_price_id) views.set(suggestion.supplier_price_id, suggestion);
    for (const alternative of suggestion.alternatives) {
      if (!views.has(alternative.supplier_price_id)) views.set(alternative.supplier_price_id, alternative);
    }
    const offers: UsableOffer[] = [];
    for (const [supplierPriceId, offer] of views) {
      const conditions = input.conditions.get(supplierPriceId);
      if (!conditions) continue;
      const refusal = supplierOfferIneligibility({ ...conditions, currency: catalogueCurrency(offer.currency) },
        { currency: input.currency, quantity: Number.isFinite(quantity) ? quantity : null, unit: line.unit_code });
      if (refusal) continue;
      const price = alternativePriceForLineUnit(offer, line.unit_code);
      if (priceProposalUnitToken(price.unit) !== lineUnit || !validCents(price.priceCents)) continue;
      offers.push({ supplierPriceId, offer, priceCents: price.priceCents, conditions });
    }
    // The article's own reference price, in the article's unit: no conversion exists for it.
    const referencePrice = referencePriceOf(suggestion);
    const reference = referencePrice && catalogueCurrency(referencePrice.currency) === currency &&
      priceProposalUnitToken(referencePrice.unit) === lineUnit && validCents(referencePrice.cents) ? referencePrice : null;
    if (offers.length > 0 || reference) usable.set(suggestion.product_id, { suggestion, offers, reference });
  }
  // Same deterministic comparison as the price reuse: a different DN, size or thickness excludes the article.
  const [match] = matchPriceReuseLines({
    targets: [{ id: line.id, title: line.title, unitCode: lineUnit, sectionPath: [] }],
    references: [...usable.values()].map(({ suggestion }) => ({
      id: suggestion.product_id, title: suggestion.product_designation, unitCode: lineUnit, sectionPath: [], priced: true,
      priceKey: suggestion.product_id,
    })),
  });
  const candidates: PriceProposalCandidate[] = [];
  for (const comparison of match?.candidates ?? []) {
    const { suggestion, offers, reference } = usable.get(comparison.referenceId)!;
    const shared = {
      exact: comparison.exact, score: comparison.score, differences: comparison.differences,
      designation: suggestion.product_designation, hoursPerUnit: null, scope: "supply_only" as const,
      productReference: suggestion.product_reference,
    };
    // As the line's menu writes it, without the designation: the line keeps its own wording and unit. The FO
    // family is sent only to a line that has none: on the others, the writer applies the article's own family, if it has one.
    const supplyTypeId = line.supply_type_id ? null : input.supplyTypeIdOf(suggestion);
    const supplyData: PriceProposalData = { pricing_status: "priced", product_id: suggestion.product_id,
      ...(supplyTypeId ? { supply_type_id: supplyTypeId } : {}) };
    for (const { supplierPriceId, offer, priceCents, conditions } of offers) {
      const transportMode = offer.transport_mode ?? conditions.transport_mode ?? null;
      candidates.push({
        ...shared, proposalId: `offer:${supplierPriceId}`, source: "supplier_offer",
        confidence: confidenceOf(comparison.exact, comparison.score, offer.is_stale),
        supplyCostCents: priceCents, priceDate: offer.updated_at, isStale: offer.is_stale,
        supplierName: offer.supplier_name, supplierReference: offer.supplier_reference, transportMode,
        data: { ...supplyData, unit_price_ht_cents: priceCents, selected_supplier_price_id: supplierPriceId },
        foOrigin: { kind: "supplier", source_id: supplierPriceId, transport_mode: transportMode },
      });
    }
    if (reference) {
      const stale = isOlderThan(reference.updatedAt, input.stalePriceDays, input.now);
      const warning = referenceQuantityWarning(quantity, line.unit_code, reference);
      candidates.push({
        ...shared, proposalId: `article:${suggestion.product_id}`, source: "catalogue_reference",
        differences: warning ? [...shared.differences, warning] : shared.differences,
        confidence: confidenceOf(comparison.exact, comparison.score, stale),
        supplyCostCents: reference.cents, priceDate: reference.updatedAt, isStale: stale,
        supplierName: null, supplierReference: null, transportMode: reference.transportMode,
        data: { ...supplyData, unit_price_ht_cents: reference.cents, selected_supplier_price_id: null },
        foOrigin: { kind: "reference", source_id: suggestion.product_id, transport_mode: reference.transportMode },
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
  const poseOnly = (line: Pick<PriceProposalLine, "line_nature">) => line.line_nature === "pose_only";
  // Each nature is matched against its own references, before the matcher keeps its five best: prices of the other
  // nature never take a place.
  const matches = [true, false].flatMap((nature) => {
    const lines = input.lines.filter((line) => poseOnly(line) === nature);
    if (lines.length === 0) return [];
    return matchPriceReuseLines({
      targets: lines.map((line) => ({ id: line.id, title: line.title, unitCode: priceProposalUnitToken(line.unit_code), sectionPath: [] })),
      references: input.references.filter((reference) => poseOnly(reference) === nature).map((reference) => ({
        id: reference.id, title: reference.title, unitCode: priceProposalUnitToken(reference.unit_code), sectionPath: [],
        priced: reference.item_type === "line" && reference.pricing_status === "priced" &&
          hasPriceReuseInput(reference as Parameters<typeof hasPriceReuseInput>[0]),
        priceKey: input.priceKey(reference),
      })),
    });
  });
  return new Map(matches.map((match) => {
    const severalPrices = match.notes.some((note) => note.startsWith("Plusieurs prix"));
    return [match.lineId, match.candidates.map((candidate) => ({ reference: byId.get(candidate.referenceId)!,
      exact: candidate.exact, score: candidate.score, differences: candidate.differences, severalPrices }))];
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

/** L'écriture d'une proposition sur sa ligne : ses entrées, et l'origine FO d'une offre ou d'un article avec son jeton. */
export function priceProposalOperation(lineId: string, proposal: Pick<PriceProposalCandidate, "data" | "foOrigin">,
  newSelectionId: (lineId: string) => string): PriceProposalOperation {
  const origin = proposal.foOrigin;
  return { op: "update", id: lineId, data: origin
    ? { ...proposal.data, fo_price_origin: { selection_id: newSelectionId(lineId), ...origin } }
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
  /** Jeton de sélection de l'origine FO écrite sur une ligne (dérivé de la clé d'écriture en production). */
  newSelectionId: (lineId: string) => string;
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

/** Route dont l'empreinte d'une demande porte le nom : une clé d'une autre écriture ne la rejoue jamais. */
export const PRICE_PROPOSAL_APPLY_ROUTE = "POST /api/estimates/{versionId}/price-proposals";

/**
 * Empreinte canonique d'une application de prix : route, version, jeton de recherche exact à la microseconde, et pour
 * chaque ligne, dans l'ordre envoyé, la proposition (offre, article ou ligne de devis source), le PR FO et le PU
 * confirmés. La clé d'écriture en dérive : un reçu n'est retrouvé, et rejoué, que pour une demande identique.
 */
export function priceProposalRequestFingerprint(input: {
  versionId: string;
  targetUpdatedAt: string;
  selections: readonly PriceProposalSelection[];
}) {
  const micros = estimateVersionTokenMicroseconds(input.targetUpdatedAt);
  return JSON.stringify({
    route: PRICE_PROPOSAL_APPLY_ROUTE,
    version_id: input.versionId.toLowerCase(),
    target_updated_at: Number.isFinite(micros) ? micros : input.targetUpdatedAt,
    selections: input.selections.map((selection) => [selection.line_id.toLowerCase(), selection.proposal_id.toLowerCase(),
      selection.expected_supply_cost_cents, selection.expected_pu_ht_cents]),
  });
}
