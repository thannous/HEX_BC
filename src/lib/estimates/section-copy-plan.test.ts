import { describe, expect, it } from "vitest";

import {
  buildImportedSubtreePayload,
  collectSectionSubtreeItems,
  prepareSectionsImport,
  selectSectionImportSubtrees,
} from "@/lib/estimates/section-copy-plan";
import { planV3SectionCopy } from "@/lib/estimates/v3-section-copy";
import type { EstimateItemRow } from "@/lib/estimates/version-read-server";

function item(overrides: Partial<EstimateItemRow>): EstimateItemRow {
  return {
    id: "line", tenant_id: "source-tenant", version_id: "source-version",
    created_at: "2026-10-28T09:00:00.000Z", updated_at: "2026-10-28T09:00:00.000Z",
    parent_id: "section", item_type: "line", position: 1, title: "Tube acier", aid: "A.1",
    description: "ml", line_nature: "supply_and_labor",
    quantity: 2, unit_price_ht_cents: 1000, tax_rate_bp: 2000, k_fo: 1.1,
    h_mo: 1, h_mo_majoration: 1.2, k_mo: 1.3, labor_role_id: "role",
    h_mo_atelier: 0.5, k_mo_atelier: 1.1, labor_role_atelier_id: "workshop-role",
    h_mo_chantier: 0.5, k_mo_chantier: 1.2, labor_role_chantier_id: "site-role",
    category_id: "category", supply_type_id: "supply", product_id: "product",
    selected_supplier_price_id: "price", pu_ht_cents: 4500,
    line_total_ht_cents: 9000, line_tax_cents: 1800, line_total_ttc_cents: 10800,
    source_provider: "takeoff", source_job_id: "job", source_file_name: "lot.pdf",
    source_page: 4, source_metadata: { extraction: "measured" },
    unit_code: null, pricing_status: "priced", fo_price_origin: null, fo_provision: 1,
    h_mo_per_unit: null, h_mo_atelier_per_unit: null, h_mo_chantier_per_unit: null,
    snapshot_fo_ht_cents: null, snapshot_gross_fo_ht_cents: null,
    snapshot_gross_ht_cents: null, snapshot_mo_atelier_ht_cents: null,
    snapshot_mo_chantier_ht_cents: null, snapshot_mo_ht_cents: null,
    snapshot_pu_ht_cents: null, status_reason: null, was_not_priced: false, offer_choice: null,
    ...overrides,
  };
}

function hierarchy() {
  return [
    item({ id: "section", item_type: "section", title: "Plomberie", parent_id: null, position: 1 }),
    item({ id: "subsection", item_type: "section", title: "Tubes", parent_id: "section", position: 2 }),
    item({ id: "line", parent_id: "subsection", position: 4 }),
    item({ id: "direct-line", parent_id: "section", position: 5, title: "Vanne" }),
    item({ id: "other", item_type: "section", title: "Chauffage", parent_id: null, position: 9 }),
  ];
}

function idsFor(subtrees: ReturnType<typeof selectSectionImportSubtrees>) {
  return subtrees.map((subtree, index) => new Map(
    subtree.orderedSubtreeItems.map((row) => [row.id, `copy-${index}-${row.id}`])
  ));
}

describe("section copy selection and hierarchy", () => {
  it("does not import a selected descendant twice when its ancestor is also selected", () => {
    expect(selectSectionImportSubtrees(hierarchy(), ["subsection", "section", "other"])
      .map((subtree) => subtree.rootSection.id)).toEqual(["section", "other"]);
  });

  it("remaps hierarchy and ownership while preserving priced values and provenance", () => {
    const subtree = collectSectionSubtreeItems("section", hierarchy())!;
    const identities = new Map(subtree.orderedSubtreeItems.map((row) => [row.id, `copy-${row.id}`]));
    const before = structuredClone(subtree);
    const copied = buildImportedSubtreePayload({
      subtree, tenantId: "target-tenant", targetVersionId: "target-version",
      rootPosition: 12, rootTitle: "Plomberie (copie)", newIdBySourceId: identities,
    });
    expect(copied.items.map((row) => [row.id, row.parent_id, row.position])).toEqual([
      ["copy-section", null, 12], ["copy-subsection", "copy-section", 2],
      ["copy-line", "copy-subsection", 4], ["copy-direct-line", "copy-section", 5],
    ]);
    expect(copied.items.every((row) => row.tenant_id === "target-tenant" && row.version_id === "target-version")).toBe(true);
    expect(copied.items[2]).toMatchObject({
      title: "Tube acier", aid: "A.1", description: "ml", quantity: 2,
      unit_price_ht_cents: 1000, pu_ht_cents: 4500, tax_rate_bp: 2000,
      line_total_ht_cents: 9000, line_tax_cents: 1800, line_total_ttc_cents: 10800,
      k_fo: 1.1, h_mo: 1, h_mo_majoration: 1.2, k_mo: 1.3,
      h_mo_atelier: 0.5, k_mo_atelier: 1.1, labor_role_atelier_id: "workshop-role",
      h_mo_chantier: 0.5, k_mo_chantier: 1.2, labor_role_chantier_id: "site-role",
      selected_supplier_price_id: "price", source_provider: "takeoff", source_job_id: "job",
      source_file_name: "lot.pdf", source_page: 4, source_metadata: { extraction: "measured" },
    });
    expect(copied.created_section_ids).toEqual(["copy-section", "copy-subsection"]);
    expect(copied.created_line_ids).toEqual(["copy-line", "copy-direct-line"]);
    expect(copied.line_count).toBe(2);
    expect(subtree).toEqual(before);
    expect([...identities]).toEqual(before.orderedSubtreeItems.map((row) => [row.id, `copy-${row.id}`]));
  });
});

describe("append and merge preparation", () => {
  it("keeps hierarchy when merge has no matching target root", () => {
    const subtrees = selectSectionImportSubtrees(hierarchy(), ["section"]);
    const result = prepareSectionsImport({ subtrees, targetItems: [], mode: "merge", tenantId: "tenant", targetVersionId: "target", newIdsBySubtree: idsFor(subtrees) });
    expect(result.items[0]).toMatchObject({ id: "copy-0-section", title: "Plomberie", parent_id: null, position: 1 });
    expect(result.items[2].parent_id).toBe("copy-0-subsection");
    expect(result.createdSectionIds).toEqual(["copy-0-section", "copy-0-subsection"]);
  });
});

// A known absence must survive the real operation compaction; otherwise a copy
// invents current catalogue transport for a manual or historical purchase price.
describe("TI-534 v3 section copy price origin", () => {
  it("preserves the explicit absence for linked prices without bloating source-free lines", () => {
    for (const sourceIsV3 of [true, false]) {
      for (const linked of [true, false]) {
        const source = item({ product_id: linked ? "product" : null,
          selected_supplier_price_id: linked ? "price" : null, fo_price_origin: null });
        const [operation] = planV3SectionCopy({ payload: [{ ...source, id: "copy-line", source_metadata: source.source_metadata ?? {} }],
          sourceIdByNewId: new Map([["copy-line", source.id]]), sourceItemsById: new Map([[source.id, source]]),
          sourceIsV3, sameVersion: false }).operations;
        expect(operation.op).toBe("create");
        if (operation.op !== "create" || operation.data.item_type !== "line") throw new Error("Expected the real line create payload");
        expect(Object.hasOwn(operation.data, "fo_price_origin")).toBe(linked);
        if (linked) expect(operation.data.fo_price_origin).toBeNull();
      }
    }
  });
});

it.each([[1, 1.03, 1.03], [1.0735, 1, 1.0735]])(
  "copies effective supply coefficient %s × %s once", (kFo, provision, expected) => {
    const source = item({ k_fo: kFo, fo_provision: provision, k_fo_manual: null });
    const [operation] = planV3SectionCopy({ payload: [{ ...source, id: "copy-line", source_metadata: source.source_metadata ?? {} }],
      sourceIdByNewId: new Map([["copy-line", source.id]]), sourceItemsById: new Map([[source.id, source]]),
      sourceIsV3: true, sameVersion: false }).operations;
    expect(operation.op).toBe("create");
    if (operation.op !== "create") throw new Error("Expected line creation");
    expect(operation.data).toMatchObject({ k_fo: expected, k_fo_manual: true });
  });
// TI-682, lot C: a section copy creates new lines, which have not been « Non chiffrée »; it carries neither the internal
// reason of an exclusion nor the flag (the database sets the flag; the batch refuses it as an input).
describe("TI-682 v3 section copy of an excluded line", () => {
  it("copies the status, never the internal reason nor « was not priced »", () => {
    const source = item({ pricing_status: "out_of_scope", unit_code: "u", was_not_priced: true,
      status_reason: { code: "other_trade", note: "Lot CVC du marché" } });
    const [operation] = planV3SectionCopy({ payload: [{ ...source, id: "copy-line", source_metadata: source.source_metadata ?? {} }],
      sourceIdByNewId: new Map([["copy-line", source.id]]), sourceItemsById: new Map([[source.id, source]]),
      sourceIsV3: true, sameVersion: false }).operations;
    if (operation.op !== "create" || operation.data.item_type !== "line") throw new Error("Expected the real line create payload");
    expect(operation.data.pricing_status).toBe("out_of_scope");
    expect(Object.hasOwn(operation.data, "status_reason")).toBe(false);
    expect(Object.hasOwn(operation.data, "was_not_priced")).toBe(false);
  });
});

// Lot 4 (copy of a draft fed by item): a line a send by item fed counts as such only with the live target the send wrote
// for it. A section copied into a draft (duplicated, or imported from another version) brings the member's own lines:
// the copy keeps the line's import provenance and drops the item-send marker, so the copy is an ordinary line for the
// send by item (its writer, its page guard, its preview) and for today's writers.
describe("lot 4 v3 section copy of a line a send by item fed", () => {
  it("keeps the import provenance and drops the item-send marker, in the same version and from another one", () => {
    for (const sameVersion of [true, false]) {
      const source = item({ source_provider: "takeoff", source_metadata: { import_id: "import-1", mapped_row_id: "row-1",
        takeoff_item_send: { version: 1, item_id: "item-1", compartment_key: "together", breakdown: "together" } } });
      const plan = planV3SectionCopy({ payload: [{ ...source, id: "copy-line", source_metadata: source.source_metadata ?? {} }],
        sourceIdByNewId: new Map([["copy-line", source.id]]), sourceItemsById: new Map([[source.id, source]]),
        sourceIsV3: true, sameVersion });
      expect(plan.createdIds).toEqual([{ index: 0, id: "copy-line", source_metadata: { import_id: "import-1", mapped_row_id: "row-1" } }]);
    }
    const marked = item({ source_metadata: { takeoff_item_send: { version: 1, item_id: "item-1" } } });
    const bare = planV3SectionCopy({ payload: [{ ...marked, id: "copy-line", source_metadata: marked.source_metadata ?? {} }],
      sourceIdByNewId: new Map([["copy-line", marked.id]]), sourceItemsById: new Map([[marked.id, marked]]),
      sourceIsV3: true, sameVersion: true });
    expect(bare.createdIds).toEqual([{ index: 0, id: "copy-line" }]);
  });
});

// PU imposé (revue 1) : une ligne copiée d'une v3 vend au même PU ; une ligne d'un autre moteur n'en a pas.
describe("v3 section copy of a line with an imposed PU", () => {
  const plan = (sourceIsV3: boolean) => {
    const source = item({ unit_code: "ml", imposed_pu_ht_cents: 5666, pu_ht_cents: 5666 });
    const [operation] = planV3SectionCopy({ payload: [{ ...source, id: "copy-line", source_metadata: source.source_metadata ?? {} }],
      sourceIdByNewId: new Map([["copy-line", source.id]]), sourceItemsById: new Map([[source.id, source]]),
      sourceIsV3, sameVersion: false }).operations;
    if (operation.op !== "create" || operation.data.item_type !== "line") throw new Error("Expected the real line create payload");
    return operation.data as Record<string, unknown>;
  };

  it("carries the imposed PU of a v3 line, and never one from another engine", () => {
    expect(plan(true).imposed_pu_ht_cents).toBe(5666);
    expect(Object.hasOwn(plan(false), "imposed_pu_ht_cents")).toBe(false);
  });
});
