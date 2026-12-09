import { describe, expect, it } from "vitest";

import {
  articleDimension,
  buildVariantItems,
  declinedName,
  designationStem,
  dimensionFamilyTag,
  modelDimensionOf,
  proposeDimensionVariants,
  referenceRadical,
  type VariantArticle,
  type VariantModelLine,
} from "@/lib/estimates/assembly-dimension-variants";

// Fictional catalogue: a « FICT » steel tube and elbow in three sizes, a reduction, a support without size.
function article(id: string, overrides: Partial<VariantArticle> = {}): VariantArticle {
  return {
    id,
    reference: null,
    workbook_source_reference: null,
    designation: "Article fictif",
    material: "Acier fictif",
    dimensions: null,
    unit: "u",
    unit_price_cents: 100,
    reference_price_validation_id: null,
    labor_hours_per_unit: null,
    labor_role_id: null,
    default_k_fo: null,
    default_k_mo: null,
    ...overrides,
  };
}

const tube = (size: string, overrides: Partial<VariantArticle> = {}) =>
  article(`tube-${size}`, {
    workbook_source_reference: `Tub.FICT.${size}`,
    designation: `Tube — Acier fictif DN${size}`,
    dimensions: `DN${size}`,
    unit: "ml",
    unit_price_cents: Number(size) * 10,
    ...overrides,
  });
const elbow = (size: string, overrides: Partial<VariantArticle> = {}) =>
  article(`elbow-${size}`, {
    // Created by hand: no workbook code, same wording once the size is removed.
    designation: `Coude 90° — Acier fictif DN ${size}`,
    dimensions: `DN${size}`,
    unit_price_cents: Number(size) * 5,
    ...overrides,
  });
const reduction = article("reduction-20-15", {
  workbook_source_reference: "Red.FICT.20>15",
  designation: "Réduction — Acier fictif 20>15",
  dimensions: "20>15",
});
const support = article("support", { workbook_source_reference: "Sup.FICT.1", designation: "Support mural fictif" });

function line(id: string, overrides: Partial<VariantModelLine> = {}): VariantModelLine {
  return {
    id,
    position: 1,
    title: "Ligne fictive",
    unit: "u",
    cost_type: "material",
    default_quantity: 1,
    h_mo: 0,
    k_fo: 1,
    k_mo: 1,
    labor_role_id: null,
    supply_type_id: null,
    unit_cost_ht_cents: 0,
    loss_coeff_bp: 0,
    yield_value: null,
    yield_unit: null,
    source_metadata: {},
    product_id: null,
    ...overrides,
  };
}

const modelLines = [
  line("line-tube", { position: 1, title: "Tube — Acier fictif DN20", unit: "ml", product_id: "tube-20", default_quantity: 2, h_mo: 0.5, labor_role_id: "role-model" }),
  line("line-elbow", { position: 2, title: "Coude 90° — Acier fictif DN 20", product_id: "elbow-20", default_quantity: 4 }),
  line("line-reduction", { position: 3, title: "Réduction — Acier fictif 20>15", product_id: "reduction-20-15" }),
  line("line-support", { position: 4, title: "Support mural fictif", product_id: "support", default_quantity: 3 }),
  line("line-labor", { position: 5, title: "Pose", cost_type: "labor", h_mo: 1.5, default_quantity: 1.5, unit_cost_ht_cents: 4500 }),
];
const modelArticles = new Map([tube("20"), elbow("20"), reduction, support].map((entry) => [entry.id, entry]));

describe("articleDimension", () => {
  it("reads the size before the precision, case and spaces aside", () => {
    expect(articleDimension({ dimensions: "DN15 — 1/2\"" })).toEqual({ key: "dn15", label: "DN15" });
    expect(articleDimension({ dimensions: "dn 15" })?.key).toBe("dn15");
    expect(articleDimension({ dimensions: null })).toBeNull();
    expect(articleDimension({ dimensions: " - " })).toBeNull();
  });
});

describe("referenceRadical", () => {
  it("cuts the size off a workbook code shaped radical.size", () => {
    expect(referenceRadical("Tub.I4se.15")).toBe("tub.i4se");
    expect(referenceRadical("DB_All_data__Tub.I4se.25x20")).toBe("tub.i4se");
    expect(referenceRadical("Red.FICT.20>15")).toBe("red.fict");
  });

  it("is null without a size after the last dot", () => {
    expect(referenceRadical("Tub.X4so")).toBeNull();
    expect(referenceRadical("LST-3")).toBeNull();
    expect(referenceRadical(null)).toBeNull();
  });
});

describe("designationStem", () => {
  it("drops the size and its precision from the designation", () => {
    expect(designationStem({ designation: "Bouchon — Fonte fictive DN15 (1/2\")", dimensions: "DN15 — 1/2\"" }))
      .toBe(designationStem({ designation: "Bouchon — Fonte fictive DN20 (3/4\")", dimensions: "DN20 — 3/4\"" }));
    expect(designationStem({ designation: "Coude 90° — Acier fictif DN 20", dimensions: "DN20" })).toBe("coude 90 acier fictif");
  });
});

describe("modelDimensionOf", () => {
  it("is the most frequent size of the linked articles", () => {
    expect(modelDimensionOf(modelLines, modelArticles)).toEqual({ dimension: { key: "dn20", label: "DN20" }, reason: null });
  });

  it("explains a tie or a kit without sized article", () => {
    const tie = modelDimensionOf(
      [line("a", { product_id: "tube-20" }), line("b", { product_id: "tube-15" })],
      new Map([tube("20"), tube("15")].map((entry) => [entry.id, entry]))
    );
    expect(tie.dimension).toBeNull();
    expect(tie.reason).toContain("autant en DN15 qu’en DN20");

    const none = modelDimensionOf([line("a", { product_id: "support" }), line("b")], new Map([[support.id, support]]));
    expect(none.dimension).toBeNull();
    expect(none.reason).toContain("aucune ligne");
  });
});

describe("declinedName", () => {
  it("replaces the model's size, or appends the new one", () => {
    expect(declinedName("Réseau EC fictif DN20", "DN20", "DN25")).toBe("Réseau EC fictif DN25");
    expect(declinedName("Réseau EC fictif dn 20", "DN20", "DN100")).toBe("Réseau EC fictif DN100");
    expect(declinedName("Réseau EC fictif DN200", "DN20", "DN25")).toBe("Réseau EC fictif DN200 – DN25");
    expect(declinedName("Réseau EC fictif", "DN20", "DN25")).toBe("Réseau EC fictif – DN25");
    expect(declinedName("x".repeat(160), "DN20", "DN25")).toHaveLength(160);
  });
});

describe("proposeDimensionVariants", () => {
  const pool = [
    tube("15"), tube("20"), tube("25"),
    elbow("15"), elbow("20"), elbow("25"), elbow("25", { id: "elbow-25-bis" }),
    reduction,
    article("reduction-25-20", { workbook_source_reference: "Red.FICT.25>20", dimensions: "25>20" }),
    // Same wording, another material: never a sibling.
    elbow("32", { material: "Cuivre fictif" }),
  ];

  function propose(takenNames: string[] = []) {
    return proposeDimensionVariants({
      model: { id: "model", name: "Réseau EC fictif DN20" },
      lines: modelLines,
      modelArticles,
      pool,
      takenNames: new Set(takenNames),
    });
  }

  it("proposes the sizes the model's own-size lines have siblings in, sorted", () => {
    const proposal = propose(["Réseau EC fictif DN25"]);
    expect(proposal.unavailable_reason).toBeNull();
    expect(proposal.model.dimension).toEqual({ key: "dn20", label: "DN20" });
    expect(proposal.dimensions).toEqual([
      { key: "dn15", label: "DN15", name: "Réseau EC fictif DN15", name_taken: false },
      { key: "dn25", label: "DN25", name: "Réseau EC fictif DN25", name_taken: true },
    ]);
  });

  it("finds one sibling, leaves several or none to choose, and copies the lines without size", () => {
    const proposal = propose();
    const cells = Object.fromEntries(proposal.lines.map((entry) => [entry.model_item_id, entry]));

    expect(cells["line-tube"].treatment).toBe("declined");
    expect(cells["line-tube"].cells).toEqual([
      { dimension: "dn15", status: "found", product_id: "tube-15", candidate_ids: ["tube-15"] },
      { dimension: "dn25", status: "found", product_id: "tube-25", candidate_ids: ["tube-25"] },
    ]);
    // By designation and material: two DN25 elbows, the copper one is not a sibling.
    expect(cells["line-elbow"].cells).toEqual([
      { dimension: "dn15", status: "found", product_id: "elbow-15", candidate_ids: ["elbow-15"] },
      { dimension: "dn25", status: "to_choose", product_id: null, candidate_ids: ["elbow-25", "elbow-25-bis"] },
    ]);
    // An exception (a reduction) is never guessed.
    expect(cells["line-reduction"].cells.map((cell) => cell.status)).toEqual(["to_choose", "to_choose"]);
    expect(cells["line-support"].treatment).toBe("copied");
    expect(cells["line-support"].cells.every((cell) => cell.status === "same" && cell.product_id === "support")).toBe(true);
    expect(cells["line-labor"].cells.every((cell) => cell.status === "same" && cell.product_id === null)).toBe(true);
    expect(proposal.articles.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["tube-15", "tube-25", "elbow-25-bis", "support", "reduction-20-15"])
    );
  });

  it("says why the action is unavailable", () => {
    const unsized = proposeDimensionVariants({
      model: { id: "model", name: "Support" },
      lines: [line("a", { product_id: "support" })],
      modelArticles: new Map([[support.id, support]]),
      pool,
      takenNames: new Set(),
    });
    expect(unsized.dimensions).toEqual([]);
    expect(unsized.unavailable_reason).toContain("aucune ligne");

    const alone = proposeDimensionVariants({
      model: { id: "model", name: "Tube seul DN40" },
      lines: [line("a", { product_id: "tube-40" })],
      modelArticles: new Map([["tube-40", tube("40")]]),
      pool: [tube("40")],
      takenNames: new Set(),
    });
    expect(alone.dimensions).toEqual([]);
    expect(alone.unavailable_reason).toContain("Aucun article du kit");
  });
});

describe("buildVariantItems", () => {
  const roles = new Set(["role-model", "role-article"]);

  it("takes the sibling's laying values when it carries them, else the model line's", () => {
    const sibling = tube("25", { labor_hours_per_unit: 0.125, labor_role_id: "role-article", default_k_fo: 1.13, default_k_mo: null });
    const [tubeLine] = buildVariantItems({
      lines: [modelLines[0]],
      choices: new Map([["line-tube", { model_item_id: "line-tube", product_id: "tube-25", quantity: 3 }]]),
      articlesById: new Map([[sibling.id, sibling]]),
      laborRoleIds: roles,
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    expect(tubeLine).toMatchObject({
      title: "Tube — Acier fictif DN25",
      unit: "ml",
      product_id: "tube-25",
      unit_cost_ht_cents: 250,
      default_quantity: 3,
      h_mo: 0.375,
      labor_role_id: "role-article",
      k_fo: 1.13,
      k_mo: 1,
      position: 1,
      source_metadata: { kind: "assembly_dimension_variant_line", model_assembly_id: "model", model_item_id: "line-tube", dimension: "DN25" },
    });
  });

  it("keeps the model's role when the article's is not one of the user's, and scales the model's hours", () => {
    const sibling = tube("25", { labor_role_id: "someone-else" });
    const [tubeLine] = buildVariantItems({
      lines: [modelLines[0]],
      choices: new Map([["line-tube", { model_item_id: "line-tube", product_id: "tube-25", quantity: 4 }]]),
      articlesById: new Map([[sibling.id, sibling]]),
      laborRoleIds: roles,
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    // 0.5 h for 2 ml in the model: 1 h for 4 ml.
    expect(tubeLine).toMatchObject({ labor_role_id: "role-model", h_mo: 1, k_fo: 1, k_mo: 1 });
  });

  it("copies the lines kept as they are and makes a free line of a cell left to choose", () => {
    const items = buildVariantItems({
      lines: modelLines,
      choices: new Map([
        ["line-reduction", { model_item_id: "line-reduction", product_id: null, quantity: 1 }],
        ["line-support", { model_item_id: "line-support", product_id: "support", quantity: 5 }],
      ]),
      articlesById: modelArticles,
      laborRoleIds: roles,
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    const byPosition = Object.fromEntries(items.map((item) => [item.position, item]));
    expect(byPosition[3]).toMatchObject({
      title: "Réduction — Acier fictif 20>15 – DN25",
      product_id: null,
      unit_cost_ht_cents: 0,
      source_metadata: { kind: "assembly_dimension_variant_line", article_to_choose: true, model_item_id: "line-reduction", dimension: "DN25" },
    });
    expect(byPosition[4]).toMatchObject({ title: "Support mural fictif", product_id: "support", default_quantity: 5, source_metadata: {} });
    // No choice sent: the model line as it is.
    expect(byPosition[5]).toMatchObject({ title: "Pose", cost_type: "labor", h_mo: 1.5, default_quantity: 1.5, unit_cost_ht_cents: 4500 });
    expect(byPosition[1]).toMatchObject({ product_id: "tube-20", h_mo: 0.5 });
  });
});

describe("dimensionFamilyTag", () => {
  it("shares the model's family key, or makes the model's id the key", () => {
    expect(dimensionFamilyTag({ id: "model", source_metadata: {} }, "DN25")).toEqual({ key: "model", dimension: "DN25" });
    expect(dimensionFamilyTag({ id: "variant", source_metadata: { dimension_family: { key: "origin", dimension: "DN20" } } }, "DN32"))
      .toEqual({ key: "origin", dimension: "DN32" });
  });
});
