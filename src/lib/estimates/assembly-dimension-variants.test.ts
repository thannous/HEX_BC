import { describe, expect, it } from "vitest";

import { roundedLaborHoursNote } from "@/lib/estimates/assembly-article-link";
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
    // An article of another size than the model's (a reduction) is never replaced: kept by default, to check.
    expect(cells["line-reduction"].cells).toEqual([
      { dimension: "dn15", status: "other_dimension", product_id: "reduction-20-15", candidate_ids: ["reduction-25-20"] },
      { dimension: "dn25", status: "other_dimension", product_id: "reduction-20-15", candidate_ids: ["reduction-25-20"] },
    ]);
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

  it("declines by nominal size the articles a costing workbook words more or less precisely", () => {
    // As the costing workbook gives them: the code in the reference, a designation without size, the tube's series
    // after the nominal size, the elbow at the nominal size only, the collar at its own precision and coded by it.
    const bible = (code: string, designation: string, dimensions: string, unit = "u", material: string | null = "Inox fictif") =>
      article(code, { reference: code, designation, material, dimensions, unit });
    const sizes = [["15", "18,0x1,0", "18"], ["50", "54,0x1,5", "54"]] as const;
    const pool = sizes.flatMap(([dn, series, collar]) => [
      bible(`Tub.FIse.${dn}`, "Tube", `DN${dn} · ${series}`, "ml"),
      bible(`C45.FIse.${dn}`, "Coude 45°", `DN${dn}`),
      bible(`Col.fic.${collar}`, "Collier fictif", `DN${dn} · ${collar}`, "u", null),
    ]);
    // A support sold in a size the tube does not exist in: that size is not proposed.
    pool.push(bible("Sup.fic.50", "Support fictif", "DN50 · rapporté ml tube", "ens"), bible("Sup.fic.75", "Support fictif", "DN75 · rapporté ml tube", "ens"));
    // Same designation and material, another series: found by its code's radical, never in place of the tube.
    pool.push(bible("Tub.FIso.15", "Tube", "DN15 · 21,3x1,6", "ml"));
    const model = new Map(pool.filter((entry) => entry.id.endsWith(".50") || entry.id === "Col.fic.54").map((entry) => [entry.id, entry]));
    const proposal = proposeDimensionVariants({
      model: { id: "model", name: "Tuyauterie fictive sertie - 54,0x1,5" },
      lines: [
        line("line-tube", { title: "Tube", unit: "ml", product_id: "Tub.FIse.50" }),
        line("line-elbow", { position: 2, title: "Coude 45°", product_id: "C45.FIse.50" }),
        line("line-collar", { position: 3, title: "Collier fictif", product_id: "Col.fic.54" }),
        line("line-support", { position: 4, title: "Support fictif", unit: "ens", product_id: "Sup.fic.50" }),
      ],
      modelArticles: model,
      pool,
      takenNames: new Set(),
    });

    expect(proposal.unavailable_reason).toBeNull();
    expect(proposal.model.dimension?.label).toBe("DN50 · 54,0x1,5");
    expect(proposal.dimensions).toEqual([
      { key: "dn15·18,0x1,0", label: "DN15 · 18,0x1,0", name: "Tuyauterie fictive sertie - 18,0x1,0", name_taken: false },
    ]);
    const cells = Object.fromEntries(proposal.lines.map((entry) => [entry.model_item_id, entry.cells[0]]));
    expect(cells["line-tube"]).toMatchObject({ status: "found", product_id: "Tub.FIse.15" });
    expect(cells["line-elbow"]).toMatchObject({ status: "found", product_id: "C45.FIse.15" });
    expect(cells["line-collar"]).toMatchObject({ status: "found", product_id: "Col.fic.18" });    // No DN15 support in the catalogue: left to choose.
    expect(cells["line-support"]).toMatchObject({ status: "to_choose", product_id: null, candidate_ids: [] });
  });
});

describe("buildVariantItems", () => {
  const roles = new Set(["role-model", "role-article"]);

  it.each([
    { articleKfo: 1, modelFlag: false },
    { articleKfo: null, modelFlag: true },
  ])("retains an explicit neutral K FO when the article default is $articleKfo", ({ articleKfo, modelFlag }) => {
    const model = { ...modelLines[0], k_fo: 1, source_metadata: { k_fo_manual: modelFlag } };
    const sibling = tube("25", { default_k_fo: articleKfo });
    const { items: [variant] } = buildVariantItems({
      lines: [model],
      choices: new Map([[model.id, { model_item_id: model.id, product_id: sibling.id, quantity: 1 }]]),
      articlesById: new Map([[sibling.id, sibling]]),
      laborRoleIds: roles,
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });

    expect(variant).toMatchObject({ k_fo: 1, source_metadata: { k_fo_manual: true } });
  });

  it("takes the sibling's laying values when it carries them, else the model line's", () => {
    const sibling = tube("25", { labor_hours_per_unit: 0.125, labor_role_id: "role-article", default_k_fo: 1.13, default_k_mo: null });
    const { items: [tubeLine] } = buildVariantItems({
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
    const { items: [tubeLine] } = buildVariantItems({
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
    const { items } = buildVariantItems({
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

describe("review round: a false sibling is worse than a cell to choose", () => {
  // A valve whose size is written « DN15 » only, in a DN20 kit; its siblings in DN20 and DN25.
  const valve = (size: string, overrides: Partial<VariantArticle> = {}) =>
    article(`valve-${size}`, {
      workbook_source_reference: `Rob.FICT.${size}`,
      designation: `Robinet fictif DN${size}`,
      dimensions: `DN${size}`,
      ...overrides,
    });
  const kitLines = [
    line("line-tube", { position: 1, title: "Tube — Acier fictif DN20", unit: "ml", product_id: "tube-20", default_quantity: 2 }),
    line("line-elbow", { position: 2, title: "Coude 90° — Acier fictif DN 20", product_id: "elbow-20" }),
    line("line-valve", { position: 3, title: "Robinet fictif DN15", product_id: "valve-15" }),
    line("line-reduction", { position: 4, title: "Réduction — Acier fictif 20>15", product_id: "reduction-20-15" }),
  ];
  const kitArticles = new Map([tube("20"), elbow("20"), valve("15"), reduction].map((entry) => [entry.id, entry]));
  const kitPool = [
    tube("20"), tube("25"), elbow("20"), elbow("25"),
    valve("15"), valve("20"), valve("25"),
    reduction, article("reduction-25-20", { workbook_source_reference: "Red.FICT.25>20", dimensions: "25>20" }),
  ];

  it("keeps by default the model's article of another size, flags it, and offers its siblings", () => {
    const proposal = proposeDimensionVariants({
      model: { id: "model", name: "Réseau fictif DN20" }, lines: kitLines, modelArticles: kitArticles, pool: kitPool, takenNames: new Set(),
    });
    expect(proposal.model.dimension?.label).toBe("DN20");
    expect(proposal.dimensions.map((dimension) => dimension.label)).toEqual(["DN25"]);
    const byId = Object.fromEntries(proposal.lines.map((entry) => [entry.model_item_id, entry]));
    expect(byId["line-tube"].cells).toEqual([{ dimension: "dn25", status: "found", product_id: "tube-25", candidate_ids: ["tube-25"] }]);
    // Never the DN25 valve in place of the DN15 one: the model's article stays, to check.
    expect(byId["line-valve"].treatment).toBe("declined");
    expect(byId["line-valve"].cells).toEqual([
      { dimension: "dn25", status: "other_dimension", product_id: "valve-15", candidate_ids: ["valve-20", "valve-25"] },
    ]);
    expect(byId["line-reduction"].cells).toEqual([
      { dimension: "dn25", status: "other_dimension", product_id: "reduction-20-15", candidate_ids: ["reduction-25-20"] },
    ]);
    // Left as proposed, the kit keeps the model's article on that line, never a free line at 0 €.
    const { items } = buildVariantItems({
      lines: kitLines,
      choices: new Map(proposal.lines.map((entry) => [entry.model_item_id, { model_item_id: entry.model_item_id, product_id: entry.cells[0].product_id, quantity: entry.quantity }])),
      articlesById: new Map([...kitPool].map((entry) => [entry.id, entry])),
      laborRoleIds: new Set(),
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    expect(items[2]).toMatchObject({ product_id: "valve-15", title: "Robinet fictif DN15", source_metadata: {} });
    expect(items[3]).toMatchObject({ product_id: "reduction-20-15" });
  });

  it("settles a tie by the size the kit's name says, else stays unavailable", () => {
    const tieLines = [kitLines[0], kitLines[2]];
    expect(modelDimensionOf(tieLines, kitArticles, "Réseau fictif DN20").dimension?.label).toBe("DN20");
    expect(modelDimensionOf(tieLines, kitArticles, "Réseau fictif dn 15").dimension?.label).toBe("DN15");
    const unnamed = modelDimensionOf(tieLines, kitArticles, "Réseau fictif");
    expect(unnamed.dimension).toBeNull();
    expect(unnamed.reason).toContain("autant en DN15 qu’en DN20");
    expect(modelDimensionOf(tieLines, kitArticles, "Réseau fictif DN15/DN20").dimension).toBeNull();
    const proposal = proposeDimensionVariants({
      model: { id: "model", name: "Réseau fictif DN20" }, lines: tieLines, modelArticles: kitArticles, pool: kitPool, takenNames: new Set(),
    });
    expect(proposal.unavailable_reason).toBeNull();
    expect(proposal.model.dimension?.label).toBe("DN20");
  });

  function proposeOne(modelArticle: VariantArticle, pool: VariantArticle[]) {
    return proposeDimensionVariants({
      model: { id: "model", name: "Kit fictif" },
      lines: [line("only", { product_id: modelArticle.id, unit: modelArticle.unit })],
      modelArticles: new Map([[modelArticle.id, modelArticle]]),
      pool: [modelArticle, ...pool],
      takenNames: new Set(),
    });
  }

  it("matches by material and designation only when both articles name their material", () => {
    expect(proposeOne(elbow("20", { material: null }), [elbow("25", { material: null })]).dimensions).toEqual([]);
    expect(proposeOne(elbow("20", { material: " " }), [elbow("25")]).dimensions).toEqual([]);
    expect(proposeOne(elbow("20"), [elbow("25", { material: null })]).dimensions).toEqual([]);
  });

  it("never takes a sibling of another unit, by the code as by the designation", () => {
    const byCode = proposeOne(tube("20"), [tube("25"), tube("25", { id: "tube-25-bar", unit: "barre" }), tube("32", { unit: "barre" })]);
    expect(byCode.dimensions.map((dimension) => dimension.label)).toEqual(["DN25"]);
    expect(byCode.lines[0].cells[0]).toMatchObject({ status: "found", product_id: "tube-25", candidate_ids: ["tube-25"] });
    expect(proposeOne(elbow("20"), [elbow("25", { unit: "ml" })]).dimensions).toEqual([]);
  });

  it("reads a code's radical only when its suffix is the article's size", () => {
    // A code whose suffix is not the size: not the same article by its code.
    const wrongCandidate = tube("25", { workbook_source_reference: "Tub.FICT.40", designation: "Tube renforcé — Acier fictif DN25" });
    expect(proposeOne(tube("20"), [wrongCandidate]).dimensions).toEqual([]);
    const wrongModel = tube("20", { workbook_source_reference: "Tub.FICT.15" });
    expect(proposeOne(wrongModel, [tube("25", { designation: "Tube renforcé — Acier fictif DN25" })]).dimensions).toEqual([]);
    // Then the fallback by material and designation still applies.
    expect(proposeOne(wrongModel, [tube("25")]).lines[0].cells[0]).toMatchObject({ status: "found", product_id: "tube-25" });
    expect(proposeOne(tube("20"), [tube("25", { workbook_source_reference: "DB_All__Tub.FICT.25" })]).lines[0].cells[0])
      .toMatchObject({ status: "found" });
  });

  it("declines again a line left to choose, under a title of the new size", () => {
    const toChoose = line("line-free", {
      position: 2,
      title: "Coude 90° — Acier fictif DN 20 – DN25",
      product_id: null,
      unit_cost_ht_cents: 0,
      source_metadata: { kind: "assembly_dimension_variant_line", model_assembly_id: "first", model_item_id: "x", dimension: "DN25", article_to_choose: true },
    });
    const variantLines = [line("line-tube", { position: 1, product_id: "tube-25", unit: "ml" }), toChoose];
    const proposal = proposeDimensionVariants({
      model: { id: "variant", name: "Réseau fictif DN25" },
      lines: variantLines,
      modelArticles: new Map([["tube-25", tube("25")]]),
      pool: [tube("25"), tube("32")],
      takenNames: new Set(),
    });
    expect(proposal.lines[1]).toMatchObject({ treatment: "declined", cells: [{ dimension: "dn32", status: "to_choose", product_id: null, candidate_ids: [] }] });
    const { items } = buildVariantItems({
      lines: variantLines,
      choices: new Map(),
      articlesById: new Map([["tube-25", tube("25")]]),
      laborRoleIds: new Set(),
      dimensionLabel: "DN32",
      modelAssemblyId: "variant",
    });
    expect(items[1]).toMatchObject({
      title: "Coude 90° — Acier fictif DN 20 – DN32",
      product_id: null,
      unit_cost_ht_cents: 0,
      source_metadata: { kind: "assembly_dimension_variant_line", model_assembly_id: "variant", model_item_id: "line-free", dimension: "DN32", article_to_choose: true },
    });
  });

  it("keeps the hours per unit its rounded hours come from, and reports a zero total for a zero quantity", () => {
    const sibling = tube("25", { labor_hours_per_unit: 0.3333 });
    const { items, roundedHours } = buildVariantItems({
      lines: [modelLines[0], modelLines[1]],
      choices: new Map([
        ["line-tube", { model_item_id: "line-tube", product_id: "tube-25", quantity: 2.5 }],
        ["line-elbow", { model_item_id: "line-elbow", product_id: "elbow-20", quantity: 4 }],
      ]),
      articlesById: new Map([[sibling.id, sibling]]),
      laborRoleIds: new Set(),
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    // 0,3333 h × 2,5 = 0,83325 h, kept as 0,833 h: the line keeps its 0,3333 h per unit, which an estimate takes.
    expect(items[0].h_mo).toBe(0.833);
    expect(items[0].source_metadata).toMatchObject({ hours_per_unit: 0.3333 });
    expect(roundedHours).toEqual([]);

    // A kit line of the costing workbook (0,13 h per unit kept beside its 0,020 h for 0,15) declined at another
    // quantity: its hours come from the hours per unit it keeps, not from 0,020 / 0,15.
    const workbookLine = line("line-sleeve", { title: "Manchon", default_quantity: 0.15, h_mo: 0.02, source_metadata: { hours_per_unit: 0.13 } });
    const { items: [sleeve] } = buildVariantItems({
      lines: [workbookLine],
      choices: new Map([["line-sleeve", { model_item_id: "line-sleeve", product_id: null, quantity: 0.3 }]]),
      articlesById: new Map(),
      laborRoleIds: new Set(),
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    expect(sleeve.h_mo).toBe(0.039);
    expect(sleeve.source_metadata).toMatchObject({ hours_per_unit: 0.13 });

    const zeroQuantity = buildVariantItems({
      lines: [modelLines[0]],
      choices: new Map([["line-tube", { model_item_id: "line-tube", product_id: "tube-25", quantity: 0 }]]),
      articlesById: new Map([[sibling.id, sibling]]),
      laborRoleIds: new Set(),
      dimensionLabel: "DN25",
      modelAssemblyId: "model",
    });
    expect(zeroQuantity.items[0]).toMatchObject({ h_mo: 0, source_metadata: { hours_per_unit: 0.3333 } });
    expect(zeroQuantity.roundedHours).toEqual([{
      model_item_id: "line-tube",
      position: 1,
      title: "Tube — Acier fictif DN25",
      message: "Avec une quantité nulle, le temps de pose total est de 0 h. Les heures par unité sont conservées.",
    }]);
  });

  it("lists the model's sub-ouvrages, kept as they are", () => {
    const proposal = proposeDimensionVariants({
      model: { id: "model", name: "Réseau EC fictif DN20" },
      lines: modelLines,
      modelArticles,
      pool: [tube("20"), tube("25")],
      takenNames: new Set(),
      members: [{ child_assembly_id: "child", name: "Calorifuge fictif DN20", quantity: 2 }],
    });
    expect(proposal.members).toEqual([{ child_assembly_id: "child", name: "Calorifuge fictif DN20", quantity: 2 }]);
  });
});

describe("roundedLaborHoursNote", () => {
  it("is the editor's wording, for a zero quantity with a positive rate", () => {
    expect(roundedLaborHoursNote(0.25, 4)).toBeNull();
    // Rounded for the quantity, the hours per unit are kept beside the line's hours: nothing to say.
    expect(roundedLaborHoursNote(0.3333, 2.5)).toBeNull();
    expect(roundedLaborHoursNote(0.5, 0)).toBe("Avec une quantité nulle, le temps de pose total est de 0 h. Les heures par unité sont conservées.");
  });
});
