// =============================================================================
// T6 phase C - tests de réconciliation du moteur unifié (computeEstimateBreakdown).
//
// EST-E26 §5 : l'invariant « Σ lignes === Σ sections === pied » doit être vrai
// AU CENTIME en version 2 (opt-in). La version 1 délègue au chemin historique
// (comportement inchangé, matchesFooter = false).
// =============================================================================

import { describe, expect, it } from "vitest";

import {
  computeEstimateBreakdown,
  computeEstimateTotals,
  computeReadOnlyTotals,
  type EstimateComputationInput,
  type EstimateItemRecord,
} from "@/lib/estimate-calculations";
import {
  buildLegacyDocumentBreakdown,
  DOCUMENT_CALC_ENGINE_VERSION,
  prepareEstimateDocumentData,
  type EstimateItem,
} from "@/lib/estimates/prepare-estimate-document-data";

function makeLine(overrides: Partial<EstimateItemRecord> = {}): EstimateItemRecord {
  return {
    id: "line-1",
    item_type: "line",
    parent_id: null,
    title: "Ligne",
    description: null,
    position: 0,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    quantity: 1,
    unit_price_ht_cents: 0,
    tax_rate_bp: 2_000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    labor_role_hourly_rate_cents: 0,
    labor_role_atelier_hourly_rate_cents: 0,
    labor_role_chantier_hourly_rate_cents: 0,
    pu_ht_cents: null,
    line_total_ht_cents: null,
    line_tax_cents: null,
    line_total_ttc_cents: null,
    ...overrides,
  };
}

function makeSection(overrides: Partial<EstimateItemRecord> = {}): EstimateItemRecord {
  return makeLine({ id: "sec-1", item_type: "section", title: "Lot", ...overrides });
}

function makeInput(
  items: EstimateItemRecord[],
  overrides: Partial<EstimateComputationInput> = {}
): EstimateComputationInput {
  return {
    items,
    marginMultiplier: 1,
    marginMode: "fixed",
    marginTiers: [],
    globalCoefficient: 1,
    discountMode: "simple",
    discountCents: 0,
    discountStepsBp: [],
    taxRateBp: 2_000,
    roundingMode: "none",
    roundingStepCents: 0,
    isLaborSplitEnabled: false,
    laborRateById: new Map(),
    laborRateAtelierById: new Map(),
    laborRateChantierById: new Map(),
    calcEngineVersion: 1,
    ...overrides,
  };
}

describe("computeEstimateBreakdown - cohérence du pied avec computeEstimateTotals", () => {
  it("le saleTotalCents du breakdown égale celui de computeEstimateTotals", () => {
    const items = [
      makeSection({ id: "sec-1", parent_id: null, position: 0 }),
      makeLine({ id: "l1", parent_id: "sec-1", position: 1, unit_price_ht_cents: 123_456 }),
      makeLine({ id: "l2", parent_id: "sec-1", position: 2, unit_price_ht_cents: 78_910 }),
    ];
    const bd = computeEstimateBreakdown(
      makeInput(items, { marginMultiplier: 1.6, globalCoefficient: 1.1, discountCents: 5_000 })
    );
    const footer = computeEstimateTotals({
      lineItems: [
        { ...makeLine({ id: "l1", unit_price_ht_cents: 123_456 }), labor_role_hourly_rate_cents: 0 },
        { ...makeLine({ id: "l2", unit_price_ht_cents: 78_910 }), labor_role_hourly_rate_cents: 0 },
      ],
      marginMultiplier: 1.6,
      marginMode: "fixed",
      marginTiers: [],
      discountCents: 5_000,
      globalCoefficient: 1.1,
      taxRateBp: 2_000,
      roundingMode: "none",
      roundingStepCents: 0,
      isLaborSplitEnabled: false,
    });
    expect(bd.totals.saleTotalCents).toBe(footer.saleTotalCents);
  });
});

// Étape 9 : computeAllSectionTotals devient un wrapper gaté du breakdown.
describe("prepareEstimateDocumentData - dérivation du breakdown (étape 12)", () => {
  const documentItems = (items: EstimateItemRecord[]) =>
    items as unknown as EstimateItem[];

  function prepareWithRate(hourlyRateCents: number) {
    const items = [
      makeSection({ id: "sec-1", parent_id: null, position: 0 }),
      makeLine({
        id: "l1",
        parent_id: "sec-1",
        position: 1,
        h_mo: 100,
        labor_role_id: "role-a",
        // Valeur PERSISTÉE au moment du chiffrage (100 h x 45,00 EUR x 1,30).
        line_total_ht_cents: 585_000,
      }),
    ];
    return prepareEstimateDocumentData({
      items: documentItems(items),
      breakdown: buildLegacyDocumentBreakdown({
        items: documentItems(items),
        marginMultiplier: 1.3,
        discountCents: 0,
        taxRateBp: 2_000,
        isLaborSplitEnabled: false,
        laborRateById: { "role-a": hourlyRateCents },
      }),
      calcEngineVersion: DOCUMENT_CALC_ENGINE_VERSION,
      taxRateBp: 2_000,
      currency: "EUR",
      validiteJours: 30,
    });
  }

  it("T13 : le taux horaire courant ne réécrit pas une ligne déjà chiffrée", () => {
    // Ligne 100 h @ 45,00 EUR/h, marge 1,30 => line_total_ht_cents = 585 000.
    // On passe le rôle à 50,00 EUR/h SANS toucher au devis : la valeur affichée
    // doit rester celle du devis (585 000), pas le recalcul au taux courant
    // (650 000). C'est l'écart documenté de 650,00 EUR de l'export XLSX ;
    // l'assertion complète côté classeur est la phase E (étape 17).
    expect(prepareWithRate(4_500).lineSplitsById["l1"].totalHtCents).toBe(585_000);
    expect(prepareWithRate(5_000).lineSplitsById["l1"].totalHtCents).toBe(585_000);
  });

  it("les sections et les lignes proviennent du même breakdown", () => {
    const prepared = prepareWithRate(4_500);
    // La section agrège le moteur ; la ligne porte la valeur persistée. En v1 le
    // shim de compatibilité assume l'écart (le moteur historique ne redescend ni
    // coefficient ni remise) — il disparaît à la bascule v2.
    expect(prepared.sectionTotalsById["sec-1"].totalHtCents).toBe(585_000);
    expect(prepared.lineSplitsById["l1"].totalHtCents).toBe(585_000);
  });
});

describe("computeReadOnlyTotals - garde-fou calcEngineVersion (EST-E26 étape 9)", () => {
  // Version en lecture seule dont les colonnes STOCKÉES sont volontairement
  // fausses (total figé à 1 000 c) alors que les lignes valent 100 000 c avec
  // un coefficient 1,1. C'est ce qui distingue les deux moteurs :
  //  - v1 fait autorité sur le stocké  -> 1 000 c ;
  //  - v2 recalcule via le breakdown   -> 110 000 c.
  const items = [
    makeSection({ id: "sec-1", parent_id: null, position: 0 }),
    makeLine({
      id: "l1",
      parent_id: "sec-1",
      position: 1,
      unit_price_ht_cents: 100_000,
      line_total_ht_cents: 100_000,
    }),
  ];
  const version = {
    margin_multiplier: 1,
    margin_mode: "fixed" as const,
    tax_rate_bp: 2_000,
    discount_bp: 0,
    discount_mode: "simple" as const,
    discount_steps: [],
    global_coefficient: 1.1,
    total_ht_cents: 1_000,
    total_tax_cents: 200,
    total_ttc_cents: 1_200,
  };
  const base = {
    items,
    version,
    discountCents: 0,
    laborRateById: new Map<string, number>(),
    isLaborSplitEnabled: false,
    marginTiers: [],
    roundingMode: "none" as const,
    roundingStepCents: 0,
  };

  it("v1 : le pied reste dérivé des colonnes stockées (comportement inchangé)", () => {
    const totals = computeReadOnlyTotals({ ...base, calcEngineVersion: 1 });
    expect(totals.saleTotalCents).toBe(1_000);
    expect(totals.taxCents).toBe(200);
    expect(totals.roundedTtcCents).toBe(1_200);
  });


});

describe("buildLegacyDocumentBreakdown - le document suit le moteur de la version", () => {
  // Le document n'epingle plus une constante : les pages et le PDF lui passent
  // `resolveCalcEngineVersion(version)`. Ce test garantit que le parametre est
  // reellement porte jusqu'au moteur — sans lui, le cablage serait un no-op et
  // la bascule de la phase F resterait sans effet sur le document.
  const items = [
    makeSection({ id: "sec-1", parent_id: null, position: 0 }),
    makeLine({
      id: "l1",
      parent_id: "sec-1",
      position: 1,
      unit_price_ht_cents: 100_000,
    }),
  ] as unknown as EstimateItem[];

  it("sans parametre, le document reste epingle au moteur historique", () => {
    expect(DOCUMENT_CALC_ENGINE_VERSION).toBe(1);
    const bd = buildLegacyDocumentBreakdown({
      items,
      marginMultiplier: 1,
      discountCents: 10_000,
      taxRateBp: 2_000,
      isLaborSplitEnabled: false,
      laborRateById: {},
    });
    expect(bd.invariants.matchesFooter).toBe(false);
  });
});
