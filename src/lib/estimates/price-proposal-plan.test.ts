import { describe, expect, it } from "vitest";

import { mergeCatalogueProductSuggestions, type CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";
import {
  cataloguePriceProposals, isLineWithoutPrice, matchPreviousEstimateLines, planPriceProposalOperations,
  priceProposalCurrency, priceProposalRequestFingerprint, PriceProposalPlanError, rankPriceProposalCandidates,
  requiresExplicitChoice, type PlannedPriceProposal, type PreviousEstimateLine, type PriceProposalLine,
  type PriceProposalSelection,
} from "@/lib/estimates/price-proposal-plan";
import type { SupplierOfferConditions } from "@/lib/estimates/supplier-offer-conditions";

/*
 * Ways « Proposer les prix » can cost money, written before the plan (fictional data only):
 * 1. A line that already has a price (FO, hours, imposed PU, retained offer, FO origin) is proposed or overwritten.
 * 2. A price in another unit is proposed: an offer per bar on a line in metres without the conversion, a price per
 *    piece on a line in metres, or any price on a line without unit.
 * 3. A converted offer gives a fractional or rounded-twice amount instead of integer cents in the line's unit.
 * 4. An article whose DN contradicts the line is proposed because its other words match.
 * 5. An offer the comparison refuses (expired, archived, unmarked 0 €, other currency) is proposed.
 * 6. A supply price is proposed for a pose seule, or a pose seule price for a supplied line.
 * 7. An issued version is written.
 * 8. What is written differs from what was shown: a proposal recalculated with another price, or no longer current.
 * 9. Two selections for one line write twice.
 * 10. A price in another currency is copied as is: 100 USD become 100 EUR.
 * 11. A supply-only price is applied without anyone choosing it, and the line counts no installation.
 * 12. A retried application writes twice, or another request is answered with the first one's success.
 */

const LINE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PRODUCT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OFFER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OFFER_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SUPPLY_TYPE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NOW = Date.parse("2026-12-09T10:00:00Z");

const line = (patch: Partial<PriceProposalLine> = {}): PriceProposalLine => ({
  id: LINE, item_type: "line", title: "Coude cuivre à souder 90° DN 20", unit_code: "u", quantity: 12,
  pricing_status: "priced", line_nature: null, unit_price_ht_cents: 0, h_mo_per_unit: null, h_mo_atelier_per_unit: null,
  h_mo_chantier_per_unit: null, imposed_pu_ht_cents: null, selected_supplier_price_id: null, supply_type_id: null,
  fo_price_origin: null, ...patch,
});

const suggestion = (patch: Partial<CataloguePriceSuggestion> = {}): CataloguePriceSuggestion => ({
  price_source: "supplier", supplier_price_id: OFFER, product_id: PRODUCT,
  product_designation: "Coude cuivre à souder 90° DN 20", product_reference: "ART-001", product_type: "raccord",
  product_catalogue_status: "validated", supplier_id: "s1", supplier_name: "Négoce Fictif", supplier_reference: "NF-20",
  unit: "u", unit_price_cents: 245, adjusted_unit_price_cents: 245, currency: "EUR", updated_at: "2026-11-30T08:00:00Z",
  is_stale: false, stale_days: 180, relevance_score: 6000, has_material_index_adjustment: false, material_index_code: null,
  material_index_value: null, catalogue_url: null, transport_mode: "included", supplier_offer_count: 1, alternatives: [], ...patch,
});

const conditions = (patch: SupplierOfferConditions = {}): SupplierOfferConditions => ({
  unit: "u", is_active: true, unit_price_cents: 245, min_quantity: null, valid_from: null, valid_to: null, ...patch,
});

function proposals(target: PriceProposalLine, suggestions: CataloguePriceSuggestion[],
  offerConditions: Record<string, SupplierOfferConditions> = { [OFFER]: conditions() }, currency = "EUR", articleFamily: string | null = SUPPLY_TYPE) {
  return cataloguePriceProposals({
    line: target, suggestions, conditions: new Map(Object.entries(offerConditions)), currency, stalePriceDays: 180,
    now: NOW, supplyTypeIdOf: () => articleFamily,
  });
}

describe("isLineWithoutPrice", () => {
  it("keeps only lines without any price input (1)", () => {
    expect(isLineWithoutPrice(line())).toBe(true);
    expect(isLineWithoutPrice(line({ pricing_status: "not_priced" }))).toBe(true);
    expect(isLineWithoutPrice(line({ unit_price_ht_cents: 1 }))).toBe(false);
    expect(isLineWithoutPrice(line({ h_mo_per_unit: "0.25" }))).toBe(false);
    expect(isLineWithoutPrice(line({ imposed_pu_ht_cents: 1500 }))).toBe(false);
    expect(isLineWithoutPrice(line({ selected_supplier_price_id: OFFER }))).toBe(false);
    expect(isLineWithoutPrice(line({ fo_price_origin: { selection_id: OFFER_2, kind: "supplier", source_id: OFFER, transport_mode: null } })))
      .toBe(false);
    expect(isLineWithoutPrice(line({ pricing_status: "included" }))).toBe(false);
    expect(isLineWithoutPrice(line({ item_type: "section" }))).toBe(false);
  });
});

describe("cataloguePriceProposals", () => {
  it("proposes an eligible offer in the line's unit, in integer cents, without touching the designation", () => {
    const [proposal] = proposals(line(), [suggestion()]);
    expect(proposal).toMatchObject({
      proposalId: `offer:${OFFER}`, source: "supplier_offer", confidence: "high", exact: true, supplyCostCents: 245,
      scope: "supply_only", supplierName: "Négoce Fictif", transportMode: "included",
      data: { pricing_status: "priced", unit_price_ht_cents: 245, product_id: PRODUCT, selected_supplier_price_id: OFFER,
        supply_type_id: SUPPLY_TYPE },
      foOrigin: { kind: "supplier", source_id: OFFER, transport_mode: "included" },
    });
    expect(proposal?.data).not.toHaveProperty("title");
  });

  it("sends the family of the article with its price to a line that has another one, and none when the article has none", () => {
    const target = line({ supply_type_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
    expect(proposals(target, [suggestion()])[0]?.data).toMatchObject({ supply_type_id: SUPPLY_TYPE });
    expect(proposals(target, [suggestion()], undefined, "EUR", null)[0]?.data).not.toHaveProperty("supply_type_id");
  });

  it("never proposes a price in another unit, nor on a line without unit (2)", () => {
    expect(proposals(line({ unit_code: "ml" }), [suggestion()])).toEqual([]);
    expect(proposals(line({ unit_code: null }), [suggestion()])).toEqual([]);
    expect(proposals(line({ unit_code: "  " }), [suggestion()])).toEqual([]);
    // « Pce » is the referential's « u »: same unit.
    expect(proposals(line({ unit_code: "Pce" }), [suggestion()])).toHaveLength(1);
  });

  it("prices a converted offer per metre on a line in metres and per bar on a line in bars, in integer cents (2, 3)", () => {
    const tube = suggestion({
      product_designation: "Tube cuivre écroui Ø22", unit: "ml", purchase_unit: "barre", estimate_unit_code: "ml",
      estimate_units_per_purchase_unit: "3", adjusted_unit_price_cents: 8748, adjusted_purchase_unit_price_cents: 26245,
      unit_price_cents: 26245,
    });
    const tubeConditions = { [OFFER]: conditions({ unit: "barre", unit_price_cents: 26245, estimate_unit_code: "ml",
      estimate_units_per_purchase_unit: "3" }) };
    const perMetre = proposals(line({ title: "Tube cuivre écroui Ø22", unit_code: "ml", quantity: 9 }), [tube], tubeConditions);
    expect(perMetre.map((proposal) => proposal.supplyCostCents)).toEqual([8748]);
    const perBar = proposals(line({ title: "Tube cuivre écroui Ø22", unit_code: "barre", quantity: 3 }), [tube], tubeConditions);
    expect(perBar.map((proposal) => proposal.supplyCostCents)).toEqual([26245]);
    expect(proposals(line({ title: "Tube cuivre écroui Ø22", unit_code: "u" }), [tube], tubeConditions)).toEqual([]);
    for (const proposal of [...perMetre, ...perBar]) expect(Number.isSafeInteger(proposal.supplyCostCents)).toBe(true);
  });

  it("excludes an article whose DN contradicts the line (4)", () => {
    expect(proposals(line(), [suggestion({ product_designation: "Coude cuivre à souder 90° DN 25" })])).toEqual([]);
  });

  it("excludes offers the comparison refuses or whose conditions are unread (5)", () => {
    expect(proposals(line(), [suggestion()], { [OFFER]: conditions({ valid_to: "2026-01-31" }) })).toEqual([]);
    expect(proposals(line(), [suggestion()], { [OFFER]: conditions({ is_active: false }) })).toEqual([]);
    expect(proposals(line(), [suggestion({ currency: "USD" })])).toEqual([]);
    expect(proposals(line(), [suggestion()], {})).toEqual([]);
    expect(proposals(line(), [suggestion({ adjusted_unit_price_cents: 0, unit_price_cents: 0 })],
      { [OFFER]: conditions({ unit_price_cents: 0 }) })).toEqual([]);
  });

  it("lowers the confidence of an old offer and of an inexact designation", () => {
    expect(proposals(line(), [suggestion({ is_stale: true })])[0]?.confidence).toBe("medium");
    const inexact = proposals(line(), [suggestion({ product_designation: "Coude cuivre à souder 90° femelle DN 20" })]);
    expect(inexact[0]).toMatchObject({ exact: false });
    expect(inexact[0]?.confidence).not.toBe("high");
  });

  it("never proposes a reference price in another currency, nor an offer in another currency (10)", () => {
    const reference = suggestion({ price_source: "reference", supplier_price_id: null, supplier_id: null, supplier_name: null,
      supplier_reference: null, adjusted_unit_price_cents: 310, unit_price_cents: 310, currency: "USD" });
    expect(proposals(line(), [reference], {})).toEqual([]);
    expect(proposals(line(), [suggestion({ currency: "USD" })])).toEqual([]);
    expect(priceProposalCurrency(" usd ")).toBe("USD");
    expect(priceProposalCurrency(null)).toBe("EUR");
  });

  it("takes a catalogue price without currency as EUR: a real reference suggestion only prices an EUR draft (10)", () => {
    // The suggestion the line's menu builds from an article: products have no currency column, so it carries none.
    const [reference] = mergeCatalogueProductSuggestions({
      query: "coude", stalePriceDays: 180, supplierSuggestions: [],
      products: [{ id: PRODUCT, designation: "Coude cuivre à souder 90° DN 20", reference: "ART-001", supply_types: null,
        product_type: "raccord", material: "cuivre", grade: null, dimensions: null, standard: null, unit: "u",
        unit_price_cents: 310, updated_at: "2026-11-30T08:00:00Z" }],
    });
    expect(reference).toMatchObject({ price_source: "reference", currency: null, adjusted_unit_price_cents: 310 });
    expect(proposals(line(), [reference!], {}, "USD")).toEqual([]);
    expect(proposals(line(), [reference!], {}, "EUR")).toEqual([expect.objectContaining({
      proposalId: `article:${PRODUCT}`, supplyCostCents: 310 })]);
    // An offer without currency is read the same way.
    expect(proposals(line(), [suggestion({ currency: null })], undefined, "USD")).toEqual([]);
    expect(proposals(line(), [suggestion({ currency: null })])).toHaveLength(1);
  });

  it("avertit du volume de référence sans modifier les montants proposés ni les conditions fournisseur", () => {
    const product = suggestion({ price_source: "reference", supplier_price_id: null, reference_quantity: 800, currency: null });
    const [proposal] = proposals(line({ quantity: 30 }), [product], {});
    expect(proposal?.differences).toContain("Prix à vérifier pour 30 u. Référence validée pour 800 u.");
    expect(proposal?.data).toMatchObject({ unit_price_ht_cents: 245 });
    const [equal] = proposals(line({ quantity: 800 }), [product], {});
    expect(equal?.differences).toHaveLength(0);
    const both = proposals(line({ quantity: 30 }), [suggestion({ reference_price: {
      unit: "u", unit_price_cents: 310, transport_mode: null, updated_at: null, reference_quantity: 800,
    } })], { [OFFER]: conditions() });
    expect(both.find(p => p.source === "catalogue_reference")?.differences).toContain("Prix à vérifier pour 30 u. Référence validée pour 800 u.");
    expect(both.find(p => p.source === "supplier_offer")?.differences).toHaveLength(0);
  });

  it("proposes the article's reference price in its own unit, with its age (catalogue reference)", () => {
    const reference = suggestion({ price_source: "reference", supplier_price_id: null, supplier_id: null, supplier_name: null,
      supplier_reference: null, adjusted_unit_price_cents: 310, unit_price_cents: 310, updated_at: "2025-01-10T00:00:00Z" });
    const [proposal] = proposals(line(), [reference], {});
    expect(proposal).toMatchObject({ proposalId: `article:${PRODUCT}`, source: "catalogue_reference", supplyCostCents: 310,
      isStale: true, confidence: "medium", data: { selected_supplier_price_id: null } });
  });

  it("keeps the reference price of an article whose only offer is refused (expired offer)", () => {
    const product = { id: PRODUCT, designation: "Coude cuivre à souder 90° DN 20", reference: "ART-001", supply_types: null,
      product_type: "raccord", material: "cuivre", grade: null, dimensions: null, standard: null, unit: "u",
      unit_price_cents: 310, updated_at: "2026-11-30T08:00:00Z", reference_transport_mode: "excluded" as const };
    const merge = (withReferencePrices?: boolean) => mergeCatalogueProductSuggestions({
      query: "coude", stalePriceDays: 180, supplierSuggestions: [suggestion()], products: [product], withReferencePrices,
    });
    // The other screens keep the offer alone, as before.
    expect(merge()[0]).not.toHaveProperty("reference_price");
    const [withReference] = merge(true);
    expect(withReference).toMatchObject({ price_source: "supplier", supplier_price_id: OFFER,
      reference_price: { unit: "u", unit_price_cents: 310, transport_mode: "excluded" } });
    const expired = { [OFFER]: conditions({ valid_to: "2026-01-31" }) };
    expect(proposals(line(), [withReference!], expired)).toEqual([expect.objectContaining({
      proposalId: `article:${PRODUCT}`, source: "catalogue_reference", supplyCostCents: 310, transportMode: "excluded",
      data: expect.objectContaining({ unit_price_ht_cents: 310, selected_supplier_price_id: null }),
      foOrigin: { kind: "reference", source_id: PRODUCT, transport_mode: "excluded" } })]);
    // With an eligible offer, both are proposed; the reference price stays EUR and in the article's unit.
    expect(proposals(line(), [withReference!]).map((proposal) => proposal.proposalId))
      .toEqual([`offer:${OFFER}`, `article:${PRODUCT}`]);
    expect(proposals(line(), [withReference!], expired, "USD")).toEqual([]);
    expect(proposals(line({ unit_code: "ml" }), [withReference!], expired)).toEqual([]);
  });

  it("only compares articles with a usable price: five unusable articles leave room for a sixth that has one", () => {
    const productId = (index: number) => `0000000${index}-0000-4000-8000-000000000000`;
    const offerId = (index: number) => `1000000${index}-0000-4000-8000-000000000000`;
    const unusable = [
      suggestion({ product_id: productId(1), supplier_price_id: offerId(1) }), // offer expired
      suggestion({ product_id: productId(2), supplier_price_id: offerId(2) }), // under the minimum quantity
      suggestion({ product_id: productId(3), supplier_price_id: offerId(3), currency: "USD" }), // other currency
      suggestion({ product_id: productId(4), supplier_price_id: offerId(4), unit: "ml" }), // other unit
      suggestion({ product_id: productId(5), price_source: "none", supplier_price_id: null, supplier_id: null,
        supplier_name: null, supplier_reference: null, unit_price_cents: 0, adjusted_unit_price_cents: 0 }), // no price
    ];
    const usable = suggestion({ product_id: productId(6), supplier_price_id: offerId(6) });
    const found = proposals(line(), [...unusable, usable], {
      [offerId(1)]: conditions({ valid_to: "2026-01-31" }), [offerId(2)]: conditions({ min_quantity: 50 }),
      [offerId(3)]: conditions(), [offerId(4)]: conditions({ unit: "ml" }), [offerId(6)]: conditions(),
    });
    expect(found.map((proposal) => proposal.proposalId)).toEqual([`offer:${offerId(6)}`]);
  });

  it("never prices the supply of a pose (6)", () => {
    expect(proposals(line({ line_nature: "pose_only" }), [suggestion()])).toEqual([]);
    expect(proposals(line({ line_nature: "labor_only" }), [suggestion()])).toEqual([]);
  });

  it("ranks by confidence, then exactness, then source", () => {
    const offers = proposals(line(), [suggestion({
      alternatives: [{ kind: "best_price", supplier_price_id: OFFER_2, supplier_id: "s2", supplier_name: "Autre Négoce",
        unit_price_cents: 230, adjusted_unit_price_cents: 230, currency: "EUR", supplier_reference: null, unit: "u",
        updated_at: "2024-01-01T00:00:00Z", is_stale: true, catalogue_url: null }],
    })], { [OFFER]: conditions(), [OFFER_2]: conditions({ unit_price_cents: 230 }) });
    expect(rankPriceProposalCandidates(offers).map((proposal) => [proposal.proposalId, proposal.confidence]))
      .toEqual([[`offer:${OFFER}`, "high"], [`offer:${OFFER_2}`, "medium"]]);
  });
});

describe("matchPreviousEstimateLines", () => {
  const previous = (patch: Partial<PreviousEstimateLine>): PreviousEstimateLine => ({
    ...line({ unit_price_ht_cents: 245, h_mo_per_unit: 0.3 }), version_id: "v-old", id: "11111111-1111-4111-8111-111111111111",
    ...patch,
  });

  it("matches the same article in the same unit and keeps the pose seule apart (2, 6)", () => {
    const matches = matchPreviousEstimateLines({
      lines: [line(), line({ id: "line-pose", line_nature: "pose_only" })],
      references: [
        previous({}),
        previous({ id: "22222222-2222-4222-8222-222222222222", unit_code: "ml" }),
        previous({ id: "33333333-3333-4333-8333-333333333333", line_nature: "pose_only", unit_price_ht_cents: 0, title: "Coude cuivre à souder 90° DN 20 pose" }),
      ],
      priceKey: (reference) => reference.id,
    });
    expect(matches.get(LINE)?.map((match) => [match.reference.id, match.exact])).toEqual([["11111111-1111-4111-8111-111111111111", true]]);
    expect(matches.get("line-pose")?.map((match) => match.reference.id)).toEqual(["33333333-3333-4333-8333-333333333333"]);
  });

  it("matches each nature apart before keeping five: five references of the other nature leave room for a sixth (6)", () => {
    const reference = (index: number, patch: Partial<PreviousEstimateLine> = {}) =>
      previous({ id: `5555555${index}-5555-4555-8555-555555555555`, unit_price_ht_cents: 240 + index, ...patch });
    const poseOnly = (index: number) =>
      reference(index, { line_nature: "pose_only", unit_price_ht_cents: 0, h_mo_per_unit: 0.2 + index / 100 });
    // Five exact supplied-and-installed prices listed first, then one exact pose seule price.
    const forPose = matchPreviousEstimateLines({
      lines: [line({ line_nature: "pose_only" })], references: [1, 2, 3, 4, 5].map((index) => reference(index)).concat(poseOnly(6)),
      priceKey: (entry) => entry.id,
    });
    expect(forPose.get(LINE)?.map((match) => match.reference.id)).toEqual([poseOnly(6).id]);
    // And the other way round: five pose seule prices, then one supplied price.
    const forSupply = matchPreviousEstimateLines({
      lines: [line()], references: [1, 2, 3, 4, 5].map(poseOnly).concat(reference(6)), priceKey: (entry) => entry.id,
    });
    expect(forSupply.get(LINE)?.map((match) => match.reference.id)).toEqual([reference(6).id]);
  });

  it("never takes an unfilled reference line as a price", () => {
    const matches = matchPreviousEstimateLines({ lines: [line()], references: [previous({ unit_price_ht_cents: 0, h_mo_per_unit: null })],
      priceKey: (reference) => reference.id });
    expect(matches.get(LINE)).toEqual([]);
  });
});

describe("planPriceProposalOperations", () => {
  const planned: PlannedPriceProposal = {
    ...proposals(line(), [suggestion()])[0]!, puHtCents: 412,
  };
  const selection: PriceProposalSelection = { line_id: LINE, proposal_id: `offer:${OFFER}`, expected_supply_cost_cents: 245,
    expected_pu_ht_cents: 412 };
  const plan = (patch: Partial<Parameters<typeof planPriceProposalOperations>[0]> = {}) => planPriceProposalOperations({
    status: "draft", lines: [line()], selections: [selection], proposals: new Map([[LINE, [planned]]]),
    newSelectionId: () => "99999999-9999-4999-8999-999999999999", ...patch,
  });
  const refusal = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error instanceof PriceProposalPlanError ? error.code : String(error);
    }
    return null;
  };

  it("writes the confirmed price with a fresh FO origin, its keys in contract order", () => {
    const [operation] = plan();
    expect(operation).toEqual({ op: "update", id: LINE, data: {
      pricing_status: "priced", product_id: PRODUCT, supply_type_id: SUPPLY_TYPE, unit_price_ht_cents: 245,
      selected_supplier_price_id: OFFER,
      fo_price_origin: { selection_id: "99999999-9999-4999-8999-999999999999", kind: "supplier", source_id: OFFER, transport_mode: "included" },
    } });
    expect(Object.keys(operation!.data.fo_price_origin as object)).toEqual(["selection_id", "kind", "source_id", "transport_mode"]);
  });

  it("never writes an issued version (7)", () => {
    for (const status of ["sending", "sent", "accepted", "archived"]) expect(refusal(() => plan({ status }))).toBe("PRICE_PROPOSAL_NOT_DRAFT");
  });

  it("never overwrites a line that has a price (1)", () => {
    expect(refusal(() => plan({ lines: [line({ unit_price_ht_cents: 1 })] }))).toBe("PRICE_PROPOSAL_LINE_ALREADY_PRICED");
    expect(refusal(() => plan({ lines: [line({ h_mo_per_unit: 0.5 })] }))).toBe("PRICE_PROPOSAL_LINE_ALREADY_PRICED");
    expect(refusal(() => plan({ lines: [] }))).toBe("PRICE_PROPOSAL_LINE_NOT_FOUND");
  });

  it("writes only what was shown (8)", () => {
    expect(refusal(() => plan({ proposals: new Map() }))).toBe("PRICE_PROPOSAL_STALE");
    expect(refusal(() => plan({ selections: [{ ...selection, expected_supply_cost_cents: 244 }] }))).toBe("PRICE_PROPOSAL_PRICE_CHANGED");
    expect(refusal(() => plan({ selections: [{ ...selection, expected_pu_ht_cents: 413 }] }))).toBe("PRICE_PROPOSAL_PRICE_CHANGED");
    expect(refusal(() => plan({ proposals: new Map([[LINE, [{ ...planned, puHtCents: 413 }]]]) }))).toBe("PRICE_PROPOSAL_PRICE_CHANGED");
  });

  it("refuses two prices for one line and a fractional amount (3, 9)", () => {
    expect(refusal(() => plan({ selections: [selection, selection] }))).toBe("PRICE_PROPOSAL_DUPLICATE_LINE");
    const fractional = { ...planned, supplyCostCents: 245.5, data: { ...planned.data, unit_price_ht_cents: 245.5 } };
    expect(refusal(() => plan({ proposals: new Map([[LINE, [fractional]]]), selections: [{ ...selection, expected_supply_cost_cents: 245.5 }] })))
      .toBe("PRICE_PROPOSAL_INVALID_AMOUNT");
  });
});

describe("requiresExplicitChoice (11)", () => {
  it("asks for a line-by-line choice of a supply-only price, unless the line itself is supply only", () => {
    expect(requiresExplicitChoice(line(), { scope: "supply_only" })).toBe(true);
    expect(requiresExplicitChoice(line({ line_nature: "supply_and_labor" }), { scope: "supply_only" })).toBe(true);
    expect(requiresExplicitChoice(line({ line_nature: "supply_only" }), { scope: "supply_only" })).toBe(false);
    expect(requiresExplicitChoice(line(), { scope: "supply_and_labor" })).toBe(false);
  });
});

describe("priceProposalRequestFingerprint (12)", () => {
  const VERSION = "abababab-abab-4bab-8bab-abababababab";
  const REFERENCE = "12121212-1212-4212-8212-121212121212";
  const OTHER_REFERENCE = "34343434-3434-4434-8434-343434343434";
  const selection: PriceProposalSelection = { line_id: LINE, proposal_id: `estimate-line:${REFERENCE}`,
    expected_supply_cost_cents: 245, expected_pu_ht_cents: 319 };
  const fingerprint = (patch: Partial<PriceProposalSelection> = {}, token = "2026-12-09T08:00:00.000001Z") =>
    priceProposalRequestFingerprint({ versionId: VERSION, targetUpdatedAt: token, selections: [{ ...selection, ...patch }] });

  it("is the same for the same request, whatever the case or the notation of the same instant", () => {
    expect(fingerprint()).toBe(fingerprint({ line_id: LINE.toUpperCase() }));
    expect(fingerprint({}, "2026-12-09T08:00:00.000001+00:00")).toBe(fingerprint());
  });

  it("changes with the source line alone, the PU alone, the supply cost alone or one microsecond of the token", () => {
    expect(fingerprint({ proposal_id: `estimate-line:${OTHER_REFERENCE}` })).not.toBe(fingerprint());
    expect(fingerprint({ expected_pu_ht_cents: 320 })).not.toBe(fingerprint());
    expect(fingerprint({ expected_supply_cost_cents: 246 })).not.toBe(fingerprint());
    expect(fingerprint({}, "2026-12-09T08:00:00.000002Z")).not.toBe(fingerprint());
  });
});
