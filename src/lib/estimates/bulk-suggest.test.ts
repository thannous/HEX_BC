import { describe, expect, it } from "vitest";

import {
  computeBulkSuggestions,
  findSuggestibleLines,
  buildBulkSuggestPreview,
} from "@/lib/estimates/bulk-suggest";
import type { Database } from "@/types/database";

type EstimateLine = Database["public"]["Tables"]["estimate_items"]["Row"];
type SuggestionRule =
  Database["public"]["Tables"]["estimate_suggestion_rules"]["Row"];

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW_ISO = "2026-02-21T12:00:00.000Z";

function createLine(
  input: {
    id: string;
    title: string;
    item_type?: EstimateLine["item_type"];
  } & Partial<EstimateLine>
): EstimateLine {
  const { id, title, item_type, ...overrides } = input;

  return {
    aid: null,
    h_mo_atelier_per_unit: null,
    h_mo_chantier_per_unit: null,
    h_mo_per_unit: null,
    line_nature: null,
    pricing_status: "priced",
    product_id: null,
    snapshot_gross_fo_ht_cents: null,
    snapshot_gross_ht_cents: null,
    unit_code: null,
    id,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    tenant_id: TENANT_ID,
    version_id: VERSION_ID,
    parent_id: null,
    item_type: item_type ?? "line",
    position: 1,
    title,
    description: null,
    quantity: 1,
    unit_price_ht_cents: 0,
    tax_rate_bp: 2000,
    k_fo: 1,
    fo_price_origin: null, fo_provision: 1, status_reason: null, was_not_priced: false, offer_choice: null,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    pu_ht_cents: 0,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    line_total_ht_cents: 0,
    line_tax_cents: 0,
    line_total_ttc_cents: 0,
    ...overrides,
    source_provider: overrides.source_provider ?? null,
    source_job_id: overrides.source_job_id ?? null,
    source_file_name: overrides.source_file_name ?? null,
    source_page: overrides.source_page ?? null,
    source_metadata: overrides.source_metadata ?? {},
    snapshot_pu_ht_cents: overrides.snapshot_pu_ht_cents ?? null,
    snapshot_fo_ht_cents: overrides.snapshot_fo_ht_cents ?? null,
    snapshot_mo_ht_cents: overrides.snapshot_mo_ht_cents ?? null,
    snapshot_mo_atelier_ht_cents:
      overrides.snapshot_mo_atelier_ht_cents ?? null,
    snapshot_mo_chantier_ht_cents:
      overrides.snapshot_mo_chantier_ht_cents ?? null,
  };
}

function createRule(
  input: {
    id: string;
    match_value: string;
  } & Partial<SuggestionRule>
): SuggestionRule {
  const { id, match_value, ...overrides } = input;

  return {
    id,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    tenant_id: TENANT_ID,
    user_id: USER_ID,
    name: input.name ?? id,
    match_type: "keyword",
    match_value,
    unit: input.unit ?? null,
    category_id: input.category_id ?? null,
    k_fo: input.k_fo ?? null,
    apply_kfo_manually: input.apply_kfo_manually ?? false,
    k_mo: input.k_mo ?? null,
    labor_role_id: input.labor_role_id ?? null,
    usage_count: input.usage_count ?? 0,
    last_used_at: input.last_used_at ?? null,
    position: input.position ?? 0,
    is_active: input.is_active ?? true,
    ...overrides,
  };
}

describe("bulk-suggest", () => {
  it("finds only neutral lines that match at least one applicable rule", () => {
    const items = [
      createLine({
        id: "line-1",
        title: "Pose de fenetre PVC",
      }),
      createLine({
        id: "line-2",
        title: "Pose de fenetre aluminium",
        k_fo: 1.25,
      }),
      createLine({
        id: "line-3",
        title: "Escalier metal",
      }),
      createLine({
        id: "section-1",
        title: "Lot Menuiserie",
        item_type: "section",
      }),
      createLine({
        id: "line-4",
        title: "Brique creuse",
      }),
    ];
    const rules = [
      createRule({
        id: "rule-main",
        match_value: "fenetre",
        unit: "u",
        k_fo: 1.1,
      }),
      createRule({
        id: "rule-no-payload",
        match_value: "brique",
      }),
    ];

    const suggestible = findSuggestibleLines({
      items,
      rules,
    });

    expect(suggestible.map((entry) => entry.line.id)).toEqual(["line-1"]);
    expect(suggestible[0]?.rankedSuggestions.map((entry) => entry.rule.id)).toEqual([
      "rule-main",
    ]);
  });

  it("computes preview diffs with the best ranked rule", () => {
    const items = [
      createLine({
        id: "line-1",
        title: "Pose de fenetre",
      }),
    ];
    const rules = [
      createRule({
        id: "rule-low-usage",
        match_value: "fenetre",
        unit: "u",
        category_id: "44444444-4444-4444-8444-444444444444",
        k_fo: 1.2,
        k_mo: 1.1,
        usage_count: 2,
      }),
      createRule({
        id: "rule-high-usage",
        match_value: "fenetre",
        unit: "ml",
        category_id: "55555555-5555-4555-8555-555555555555",
        k_fo: 1.35,
        k_mo: 1.18,
        usage_count: 30,
      }),
    ];

    const result = computeBulkSuggestions({
      items,
      rules,
    });

    expect(result.scannedLineCount).toBe(1);
    expect(result.suggestibleLineCount).toBe(1);
    expect(result.suggestions).toHaveLength(1);

    const suggestion = result.suggestions[0];
    expect(suggestion?.rule.id).toBe("rule-high-usage");
    expect(suggestion?.updates).toEqual({
      description: "ml",
      k_fo: 1.35,
      k_mo: 1.18,
      category_id: "55555555-5555-4555-8555-555555555555",
    });
    expect(suggestion?.current).toEqual({
      description: null,
      k_fo: 1,
      k_mo: 1,
      category_id: null,
    });
    expect(suggestion?.proposed).toEqual({
      description: "ml",
      k_fo: 1.35,
      k_mo: 1.18,
      category_id: "55555555-5555-4555-8555-555555555555",
    });
    expect(suggestion?.diff.map((entry) => entry.field)).toEqual([
      "description",
      "k_fo",
      "k_mo",
      "category_id",
    ]);
  });
});

it("offers a rule for an automatic K FO and preserves a manual neutral coefficient", () => {
  const items = [createLine({ id: "automatic", title: "Tube cuivre", k_fo: 1.13, k_fo_manual: false }), createLine({ id: "manual", title: "Tube cuivre", k_fo: 1, k_fo_manual: true })];
  const rules = [createRule({ id: "tube-rule", match_value: "tube", k_fo: 1.2 })];
  expect(findSuggestibleLines({ items, rules }).map(entry => entry.line.id)).toEqual(["automatic"]);
  const preview = buildBulkSuggestPreview({ items, suggestionRules: rules, categories: [] });
  expect(preview).toHaveLength(1);
  expect(preview[0].patch).toMatchObject({ k_fo: 1.2 });
});


it("chooses an applicable v3 rule without changing the existing unit or an unknown K FO", () => {
  const item = createLine({ id: "legacy", title: "Tube cuivre", unit_code: "ml", k_fo_manual: null, k_fo: 1.13 });
  const unitOnly = Array.from({ length: 6 }, (_, index) => createRule({
    id: `unit-${index}`, name: `Unité ${index}`, match_value: "tube cuivre", unit: "u", k_fo: 1.04, position: index,
  }));
  const category = createRule({ id: "category", match_value: "tube", category_id: "supply", position: 99 });
  const preview = buildBulkSuggestPreview({ items: [item], suggestionRules: [...unitOnly, category], categories: [], unitTarget: "unit_code" });
  expect(preview.map(({ itemId, patch }) => ({ itemId, patch }))).toEqual([
    { itemId: "legacy", patch: { category_id: "supply" } },
  ]);
});

it("offers an explicit K FO override at the current automatic value", () => {
  const item = createLine({ id: "automatic", title: "Tube cuivre", k_fo_manual: false, k_fo: 1.13 });
  const rule = createRule({ id: "tube", match_value: "tube", k_fo: 1.13, apply_kfo_manually: true });
  const preview = buildBulkSuggestPreview({ items: [item], suggestionRules: [rule], categories: [], unitTarget: "unit_code" });
  expect(preview[0]?.patch).toEqual({ k_fo: 1.13 });
  expect(preview[0]?.changes).toEqual([{ field: "k_fo", label: "K FO", currentDisplay: "1.13", proposedDisplay: "1.13 (manuel)" }]);
});

it("preserves old K FO values until a rule explicitly overrides an automatic v3 line", () => {
  const items = [
    createLine({ id: "auto", title: "Tube cuivre", k_fo_manual: false, k_fo: 1.13 }),
    createLine({ id: "manual", title: "Tube cuivre", k_fo_manual: true, k_fo: 1 }),
    createLine({ id: "unknown", title: "Tube cuivre", k_fo_manual: null, k_fo: 1 }),
  ];
  const legacy = createRule({ id: "tube", match_value: "tube", k_fo: 1.03 });
  const preview = (rule: typeof legacy) => buildBulkSuggestPreview({ items, suggestionRules: [rule], categories: [], unitTarget: "unit_code" });
  expect(preview(legacy)).toEqual([]);
  expect(preview({ ...legacy, apply_kfo_manually: true })).toEqual([
    expect.objectContaining({ itemId: "auto", patch: expect.objectContaining({ k_fo: 1.03 }) }),
  ]);
});
