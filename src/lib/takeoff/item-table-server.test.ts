import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./item-remeasure-server", () => ({ readFirstMeasurePlans: vi.fn() }));
vi.mock("./feature-flags", () => ({ getTakeoffLowConfidenceThresholdForTenant: vi.fn(async () => 0.5) }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { itemAuditResponse } from "./item-audit";
import { freezeAffaireItemSelection, readAffaireItemAudit, readAffaireItemHistory, readAffaireItemLine, readAffaireItemProofs, readAffaireItemTable, readRetainedItemPage } from "./item-table-server";
import { readFirstMeasurePlans } from "./item-remeasure-server";
import { ITEM_REVIEW_LIMITS } from "./item-table";
import { itemRemeasureCommandSchema, itemRemeasurePreviewRequestSchema, itemReviewCommandSchema, retainedItemPageSchema } from "./item-table-contracts";
import { describeItemUncertainty } from "./item-uncertainty";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "88888888-8888-4888-8888-888888888888";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const PLAN = "55555555-5555-4555-8555-555555555555";
const itemId = (index: number) => `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`;
const rowId = (index: number) => `00000000-0000-4000-c000-${String(index).padStart(12, "0")}`;

/** An answer as private.takeoff_item_answer_document gives it. */
function answer(index: number, outcome: "measured" | "not_found") {
  return {
    answer_id: `00000000-0000-4000-b000-${String(index).padStart(12, "0")}`, job_id: "33333333-3333-4333-8333-333333333333",
    item_id: itemId(index), list_revision_id: "44444444-4444-4444-8444-444444444444", plan_file_id: PLAN, plan_logical_id: PLAN,
    plan_generation: null, outcome, quantity: outcome === "measured" ? 3 : null, unit: outcome === "measured" ? "u" : null,
    candidate_quantity: null, candidate_unit: null, searched_pages: [1], unreadable_pages: [],
    reasons: outcome === "measured" ? [] : [{ code: "NO_INDICATION", by: "model", text: "Aucun indice.", chunk_id: null }],
    reason_code: outcome === "measured" ? null : "NO_INDICATION", reason_text: outcome === "measured" ? null : "Aucun indice.",
    revision: "a".repeat(64), reading_revision: 1, replaces_answer_id: null, published_at: "2026-11-22T09:00:00Z",
    observations: outcome === "measured" ? [{ observation_id: `00000000-0000-4000-d000-${String(index).padStart(12, "0")}`,
      ordinal: 1, role: "contribution", source: "model", page: 1, quantity: 3, unit: "u", measurement_basis: null,
      evidence: "Symboles fictifs", confidence: 0.9, method: "symbol_count", chunk_id: null, vector_item_id: null,
      takeoff_item_id: rowId(index), occurrence_coverage: "page_total" }] : [],
  };
}

/** A row of public.read_takeoff_item_table. */
function tableRow(index: number, extra: Record<string, unknown> = {}) {
  return {
    item_id: itemId(index), item_position: index, label: `Poste ${index}`, expected_unit: "u",
    sections: [{ id: "s", title: "Plomberie", order: 1 }], reference_quantity: null, origin_kind: "template", dpgf_reference: null,
    family: "Plomberie", state: "measured", expected: 1, answered: 1, in_flight: 0, ended: 0, decision: "pending",
    matching_items: 2, page_offset: 0, focus_found: false, entry: null,
    readings: [{ plan_logical_id: PLAN, plan_file_id: PLAN, plan_name: "Plan RDC", plan_generation: null, location_key: "A|RDC",
      location_label: "A · RDC", job_id: "33333333-3333-4333-8333-333333333333", unit_state: "succeeded", reading: "answered",
      answer: answer(index, index === 0 ? "measured" : "not_found"), decision: null, decision_revision: 0, entry: null }],
    ...extra,
  };
}

const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
const reads: string[] = [];
let tableRows: Array<Record<string, unknown>> = [];
const enrichedIds: string[] = [];
let planFacets = 0;
let sectionRows: ReturnType<typeof tableRow>[] | null = null;
let takeoffRows: Array<Record<string, unknown>> = [];
let wholeEntries: Array<Record<string, unknown>> = [];
let events: Array<Record<string, unknown>> = [];
/** The postes' vertical parts (lot 2c) and their journal, as a member reads them. */
let verticalParts: Array<Record<string, unknown>> = [];
let verticalEvents: Array<Record<string, unknown>> = [];
let jobRows: Array<Record<string, unknown>> = [];
let visiblePlanFiles: string[] | null = null;
/** The answers' counted marks states (lot 5), as a member reads them. */
let marksStates: Array<{ answer_id: string; revision: number }> = [];
/**
 * The recorded sources of the affaire's latest list revision; its earlier revision has the other origin, and another
 * affaire's revision of a DPGF list stands beside them.
 */
let listSources: unknown = { kind: "template" };
const ranges: Array<[number, number]> = [];

function memberClient() {
  const from = (table: string) => {
    reads.push(table);
    const data = table === "plan_files" ? (visiblePlanFiles ?? []).map((id) => ({ id }))
      : table === "affaire_intake_documents" ? []
      : table === "takeoff_items" ? takeoffRows
      : table === "takeoff_list_revisions" ? [
        { id: "55555555-5555-4555-8555-555555555555", revision: 9, item_count: 1, sources: { kind: "dpgf" }, tenant_id: TENANT, project_id: OTHER_PROJECT },
        // The earlier revision comes first, as a table without order may give it.
        { id: "33333333-3333-4333-8333-333333333333", revision: 1, item_count: 1, tenant_id: TENANT, project_id: PROJECT,
          sources: (listSources as { kind?: string } | null)?.kind === "dpgf" ? { kind: "template", templateKey: "plomberie" } : { kind: "dpgf" } },
        { id: "44444444-4444-4444-8444-444444444444", revision: 2, item_count: sectionRows?.length ?? 2, sources: listSources, tenant_id: TENANT,
          project_id: PROJECT }]
        : table === "takeoff_list_revision_entries" ? sectionRows ?? []
        : table === "takeoff_item_review_events" ? events
        : table === "takeoff_item_vertical_parts" ? verticalParts
        : table === "takeoff_item_vertical_part_events" ? verticalEvents
          : table === "takeoff_jobs" ? jobRows
          : table === "takeoff_item_entries" ? wholeEntries : table === "takeoff_item_answer_decisions" ? []
          : table === "takeoff_count_answer_states" ? marksStates
          : table === "profiles" ? [{ id: MEMBER, full_name: " Léa Martin " }] : (() => { throw new Error(`Unexpected read of ${table}.`); })();
    const builder: Record<string, unknown> = {};
    // The journal is read as PostgREST reads it: its filters, its order and its range (both ends included).
    const filters: Array<[string, unknown]> = [];
    let referenceOnly = false;
    const orders: Array<{ column: string; ascending: boolean }> = [];
    let range: [number, number] | null = null;
    let columns: string[] | null = null;
    let limit: number | null = null;
    builder.is = () => builder;
    builder.in = (column: string, ids: string[]) => {
      if (table === "takeoff_item_vertical_parts" && column === "item_id") enrichedIds.push(...ids);
      return builder;
    };
    builder.limit = (count: number) => {
      limit = count;
      return builder;
    };
    builder.select = (selected: string) => {
      columns = selected.split(",").map((column) => column.trim());
      return builder;
    };
    builder.not = (column: string, operator: string, value: unknown) => {
      if (column === "reference_quantity" && operator === "is" && value === null) referenceOnly = true;
      return builder;
    };
    builder.eq = (column: string, value: unknown) => {
      filters.push([column, value]);
      return builder;
    };
    builder.order = (column: string, options?: { ascending?: boolean }) => {
      orders.push({ column, ascending: options?.ascending ?? true });
      return builder;
    };
    builder.range = (from: number, to: number) => {
      ranges.push([from, to]);
      range = [from, to];
      return builder;
    };
    const result = () => {
      if (referenceOnly) return data.filter((row) => "reference_quantity" in row && row.reference_quantity !== null);
      // A revision is read by its tenant and affaire, in the order and up to the limit asked, with the columns selected only.
      const compare = (left: Record<string, unknown>, right: Record<string, unknown>) => {
        for (const by of orders) {
          const [a, b] = [left[by.column], right[by.column]];
          const sign = typeof a === "string" ? String(a).localeCompare(String(b)) : Number(a) - Number(b);
          if (sign) return sign * (by.ascending ? 1 : -1);
        }
        return 0;
      };
      if (table === "takeoff_list_revisions") {
        const picked = columns;
        const rows = (data as Array<Record<string, unknown>>).filter((row) => filters.every(([column, value]) => row[column] === value));
        rows.sort(compare);
        return rows.slice(0, limit ?? rows.length)
          .map((row) => picked ? Object.fromEntries(picked.map((column) => [column, row[column]])) : row);
      }
      if (table === "takeoff_list_revision_entries" && range) return data.slice(range[0], range[1] + 1);
      if (table !== "takeoff_item_review_events" && table !== "takeoff_item_vertical_part_events") return data;
      const sorted = data.filter((row) => filters.every(([column, value]) => row[column] === value));
      sorted.sort(compare);
      return range ? sorted.slice(range[0], range[1] + 1) : sorted;
    };
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: result(), error: null }).then(resolve);
    return builder;
  };
  // The facets are read in pages: order, then a range, as the Data API serves them.
  const paged = (rows: unknown[]) => {
    let range: [number, number] | null = null;
    const builder = {
      order: () => builder,
      range: (from: number, to: number) => { range = [from, to]; return builder; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({
        data: range ? rows.slice(range[0], range[1] + 1) : rows, error: null,
      }).then(resolve),
    };
    return builder;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "can_access_takeoff_project") return Promise.resolve({ data: visiblePlanFiles === null, error: null });
    if (name === "read_takeoff_count_mark_summaries") return Promise.resolve({ data: [], error: null });
    if (name === "read_takeoff_item_table") {
      const offset = Number(args.p_offset ?? 0);
      if (sectionRows) {
        const families = args.p_families as string[] | undefined;
        const ids = args.p_item_ids as string[] | undefined;
        const matching = tableRows.filter((row) => (!families || families.includes(String(row.family)))
          && (!ids || ids.includes(String(row.item_id))));
        const data = matching.slice(offset, offset + Number(args.p_limit)).map((row) => ({
          ...row, matching_items: matching.length, page_offset: offset,
        }));
        return Promise.resolve({ data, error: null });
      }
      return Promise.resolve({ data: offset > 0 && tableRows.length && tableRows[0].page_offset === 0 ? [] : tableRows, error: null });
    }
    if (name === "count_takeoff_item_table") {
      if (sectionRows) {
        const families = new Map<string, number>();
        for (const row of tableRows) families.set(String(row.family), (families.get(String(row.family)) ?? 0) + 1);
        return paged([
          ...[...families].map(([value, items]) => ({ facet: "family", value, items })),
          ...Array.from({ length: planFacets }, (_, i) => ({ facet: "plan", value: rowId(i), label: "Plan " + i, items: 1 })),
        ]);
      }
      return paged([{ facet: "state", value: "measured", label: null, items: 1 },
        { facet: "plan", value: PLAN, label: "Plan RDC", items: 2 }, { facet: "family", value: "Plomberie", label: null, items: 2 },
        { facet: "location", value: "A|RDC", label: "A · RDC", items: 2 }]);
    }
    throw new Error(`Unexpected call of ${name}.`);
  };
  return { from, rpc };
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  reads.length = 0;
  ranges.length = 0;
  wholeEntries = [];
  events = [];
  verticalParts = [];
  verticalEvents = [];
  jobRows = [];
  visiblePlanFiles = null;
  marksStates = [];
  listSources = { kind: "template" };
  enrichedIds.length = 0;
  planFacets = 0;
  sectionRows = null;
  tableRows = [tableRow(0), tableRow(1)];
  takeoffRows = [{ id: rowId(0), quantity: 3, unit: "u", is_verified: false, is_excluded: false, rules_stale: false, rule_results: [], confidence: 0.4, evidence: "Symboles",
    source_page: 1, metadata: {}, quantity_entry_category: null }];
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { tenantId: TENANT, userId: MEMBER, supabase: memberClient() },
    project: { id: PROJECT } } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn(async () => ({ data: true, error: null })) } as never);
});

const query = { scope: { kind: "plan" as const, planKey: PLAN }, filter: { states: ["measured" as const], families: ["Plomberie"],
  locations: ["A|RDC"], decisions: ["pending" as const] }, offset: 0, limit: 50, focusItemId: itemId(1) };

const affaireQuery = { ...query, scope: { kind: "affaire" as const }, filter: {}, focusItemId: null };

it("recherche le libellé complet dans toute la révision, sans confondre deux lots ni lire toutes les preuves", async () => {
  sectionRows = Array.from({ length: 501 }, (_, i) => tableRow(i));
  sectionRows[0] = tableRow(0, { label: "Évier   RDC" });
  sectionRows[500] = tableRow(500, { label: "Evier RDC", sections: [{ title: "Cuisine" }] });
  tableRows = sectionRows;
  expect(await readAffaireItemProofs(PROJECT, { label: "evier" })).toEqual({ status: "missing" });
  expect(await readAffaireItemProofs(PROJECT, { label: "evier RDC" })).toEqual({ status: "ambiguous" });
  expect(enrichedIds).toEqual([]);
  expect(await readAffaireItemProofs(PROJECT, { label: "evier RDC", section: "Plomberie" }))
    .toMatchObject({ status: "found", line: { itemId: itemId(0), observed: { quantity: 3 } } });
  expect(enrichedIds).toEqual([itemId(0)]);
  expect(await readAffaireItemProofs(PROJECT, { itemId: itemId(999) })).toEqual({ status: "missing" });
  vi.mocked(requireAffaireAccess).mockRejectedValueOnce(new Error("not a reader"));
  await expect(readAffaireItemProofs(OTHER_PROJECT, { itemId: itemId(0) })).rejects.toThrow("not a reader");
});

it("refuse de conclure à l’unicité si la liste des postes est tronquée", async () => {
  await expect(readAffaireItemProofs(PROJECT, { label: "Poste 0" })).rejects.toMatchObject({ status: 409 });
});

function seedGapRows() {
  const measured = (index: number, path: string[], reference: number | null) => tableRow(index, {
    sections: path.map((title) => ({ title })), family: path.join(" / "), reference_quantity: reference, origin_kind: "dpgf",
    readings: [{ ...tableRow(index).readings[0], answer: answer(index, "measured") }],
  });
  sectionRows = [
    measured(0, ["Plomberie", "Sanitaires"], 1),
    measured(1, ["Plomberie", "Sanitaires"], 2.98),
    measured(2, ["Plomberie / Sanitaires"], 1),
    measured(3, ["Plomberie"], null),
    measured(4, ["Plomberie"], 6),
  ];
  tableRows = sectionRows;
  takeoffRows = sectionRows.map((_, index) => ({ ...takeoffRows[0], id: rowId(index) }));
}

describe("readAffaireItemAudit", () => {
  it("uses the current reader and exact section roots for a single bounded read, without row data", async () => {
    seedGapRows();
    const result = itemAuditResponse.parse(await readAffaireItemAudit(PROJECT, "Plomberie"));
    expect(requireAffaireAccess).toHaveBeenCalledWith(PROJECT, "read");
    expect(result).toMatchObject({ projectId: PROJECT, section: "Plomberie", bilan: { total: 4, sansDpgf: 1, ecarts: 2,
      ecartsEnAttente: 2, preuvesIncompletes: 0, plusGrandEcartEnAttente: { libelle: "Poste 0", lot: "Plomberie", ecartPct: 200 } } });
    expect(calls.filter(call => call.name === "read_takeoff_item_table")).toHaveLength(1);
    expect(result.bilan.plusGrandEcartEnAttente).not.toHaveProperty("poste");
    expect((await readAffaireItemAudit(PROJECT, null)).bilan.total).toBe(5);
    await expect(readAffaireItemAudit(PROJECT, "Absent")).rejects.toMatchObject({ status: 409 });
  });

  it("returns just the winning quantities on request without a second read or exposing a raw answer", async () => {
    seedGapRows();
    const audit = itemAuditResponse.parse(await readAffaireItemAudit(PROJECT, "Plomberie", true));
    expect(audit.bilan.plusGrandEcartEnAttente).toEqual({ poste: itemId(0), libelle: "Poste 0", lot: "Plomberie",
      dpgf: 1, mesure: 3, retenu: null, quantiteComparee: 3, ecart: 2, ecartPct: 200, unite: "u", partiel: false });
    expect(calls.filter(call => call.name === "read_takeoff_item_table")).toHaveLength(1);
  });

  it("keeps the guard but ranks incompatible units after comparable pairs", async () => {
    seedGapRows();
    tableRows[0].expected_unit = "ens";
    const audit = await readAffaireItemAudit(PROJECT, "Plomberie");
    expect(audit.bilan).toMatchObject({ ecarts: 2, ecartsSansPourcentage: 1, conflitsUnites: 1,
      plusGrandEcartEnAttente: { libelle: "Poste 4", ecartPct: -50 } });
    const page = await readAffaireItemTable(PROJECT, { ...affaireQuery, gapOrder: "percent", filter: { gap: "review", sections: ["Plomberie"] } });
    expect(page.page.lines.map(line => line.label)).toEqual(["Poste 4", "Poste 0"]);
  });

  it("never reports success for truncated, duplicated or oversized results, or a denied read", async () => {
    tableRows = [tableRow(0)];
    await expect(readAffaireItemAudit(PROJECT, null)).rejects.toMatchObject({ status: 409 });
    tableRows.push(tableRow(0));
    await expect(readAffaireItemAudit(PROJECT, null)).rejects.toMatchObject({ status: 409 });
    tableRows = [tableRow(0, { matching_items: ITEM_REVIEW_LIMITS.items + 1 })];
    await expect(readAffaireItemAudit(PROJECT, null)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_ITEM_SELECTION_TOO_LARGE" });
    vi.mocked(requireAffaireAccess).mockRejectedValueOnce(new Error("not a reader"));
    await expect(readAffaireItemAudit(OTHER_PROJECT, null)).rejects.toThrow("not a reader");
  });
});

describe("readRetainedItemPage", () => {
  it("uses the reader's current quantities and locations without returning observations or reviewer names", async () => {
    const row = tableRow(0);
    tableRows[0] = { ...row, readings: row.readings.map((reading) => ({ ...reading, decision_revision: 1,
      decision: { kind: "accepted", actor_id: MEMBER, decided_at: "2026-11-22T09:00:00Z", revision: 1 } })) };
    takeoffRows[0].quantity = 9;
    takeoffRows[0].is_verified = true;
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn(async () => ({ data: false, error: null })) } as never);
    const page = await readRetainedItemPage(PROJECT, 0);
    expect(requireAffaireAccess).toHaveBeenCalledWith(PROJECT, "read");
    expect(reads).not.toContain("profiles");
    expect(page.rows).toEqual([
      { itemId: itemId(0), label: "Poste 0", unit: "u", partial: false, sections: ["Plomberie"], quantities: [
        { location: { key: "A|RDC", building: "A", level: "RDC", label: "A · RDC" }, quantity: 9 },
      ] },
      { itemId: itemId(1), observed: false },
    ]);
    expect(calls.filter(({ name }) => name === "read_takeoff_item_table").map(({ args }) => args)).toEqual([
      { p_tenant_id: TENANT, p_project_id: PROJECT, p_limit: 1000, p_offset: 0 },
    ]);
  });

  it("checks affaire access before every page", async () => {
    vi.mocked(requireAffaireAccess).mockRejectedValueOnce(new Error("not a reader"));
    await expect(readRetainedItemPage(OTHER_PROJECT, 1000)).rejects.toThrow("not a reader");
    expect(requireAffaireAccess).toHaveBeenCalledWith(OTHER_PROJECT, "read");
    expect(calls).toHaveLength(0);
    expect(reads).toHaveLength(0);
  });

  it("does not mistake the limit on one read for a limit on the list", async () => {
    sectionRows = Array.from({ length: 1001 }, (_, i) => tableRow(i, { readings: [] }));
    tableRows = sectionRows;
    const tail = await readRetainedItemPage(PROJECT, 1000);
    expect(tail).toMatchObject({ list: { itemCount: 1001 }, offset: 1000, rows: [{ itemId: itemId(1000) }] });
  });

  it.each([8, 1500])("returns all %i ordinary postes in order with a single access and count", async (count) => {
    sectionRows = Array.from({ length: count }, (_, i) => tableRow(i, {
      readings: [], entry: {
        item_id: itemId(i), quantity: i + 1, unit: "u", category: "site_survey", included: true, actor_id: MEMBER, revision: 1,
        entered_at: "2026-11-22T09:00:00Z",
      },
    }));
    tableRows = sectionRows;
    const page = retainedItemPageSchema.parse(await readRetainedItemPage(PROJECT, 0));
    expect(page.rows.map((row) => [row.itemId, "quantities" in row && row.quantities[0]?.quantity]))
      .toEqual(sectionRows.map((row, i) => [row.item_id, i + 1]));
    expect(requireAffaireAccess).toHaveBeenCalledTimes(1);
    expect(calls.filter(({ name }) => name === "count_takeoff_item_table")).toHaveLength(1);
    expect(calls.filter(({ name }) => name === "read_takeoff_item_table").map(({ args }) => args.p_offset))
      .toEqual(count === 8 ? [0] : [0, 1000]);
    expect(enrichedIds).toEqual(sectionRows.map((row) => row.item_id));
  });

  it("shares the list and facets for two batches, without exceeding either bound", async () => {
    sectionRows = Array.from({ length: 2001 }, (_, i) => tableRow(i, { readings: [] }));
    tableRows = sectionRows;
    const start = retainedItemPageSchema.parse(await readRetainedItemPage(PROJECT, 0));
    expect(start.limit).toBe(2000);
    expect(start.rows).toHaveLength(2000);
    expect(calls.filter(({ name }) => name === "count_takeoff_item_table")).toHaveLength(1);
    expect(calls.filter(({ name }) => name === "read_takeoff_item_table").map(({ args }) =>
      [args.p_limit, args.p_offset])).toEqual([[1000, 0], [1000, 1000]]);
    const tail = await readRetainedItemPage(PROJECT, start.rows.length);
    expect([...start.rows, ...tail.rows].map(({ itemId }) => itemId)).toEqual(sectionRows.map((row) => row.item_id));
    expect(retainedItemPageSchema.safeParse({ ...start, rows: [...start.rows, ...tail.rows] }).success).toBe(false);
  });

  it("rejects a poste which moved across batches inside one response", async () => {
    sectionRows = Array.from({ length: 1001 }, (_, i) => tableRow(i, { readings: [] }));
    tableRows = [...sectionRows];
    tableRows[1000] = tableRows[999];
    await expect(readRetainedItemPage(PROJECT, 0)).rejects.toMatchObject({ status: 409 });
    // The failed request must not keep starting chunks after its caller can retry.
    expect(enrichedIds).toHaveLength(1000);
  });

  it.each([[2, 500, 1000], [10, 100, 200], [11, 100, 100]])(
    "keeps raw batches bounded when the affaire has %i plans", async (planCount, size, limit) => {
      sectionRows = Array.from({ length: 1001 }, (_, i) => tableRow(i, { readings: [] }));
      tableRows = sectionRows;
      planFacets = planCount;
      const page = await readRetainedItemPage(PROJECT, 0);
      expect(page.rows).toHaveLength(limit);
      const reads = calls.filter(({ name }) => name === "read_takeoff_item_table");
      expect(reads).toHaveLength(limit / size);
      expect(reads.every(({ args }) => args.p_limit === size)).toBe(true);
    },
  );

  it("resumes after the last whole poste that fits the UTF-8 response budget", async () => {
    sectionRows = Array.from({ length: 2000 }, (_, i) => tableRow(i, {
      label: "étage".repeat(730) + " " + i, readings: [], entry: {
        item_id: itemId(i), quantity: 3, unit: "u", category: "site_survey", included: true, actor_id: MEMBER, revision: 1,
        entered_at: "2026-11-22T09:00:00Z",
      },
    }));
    tableRows = sectionRows;
    const start = await readRetainedItemPage(PROJECT, 0);
    expect(start.limit).toBeGreaterThan(0);
    expect(start.limit).toBeLessThan(1000);
    expect(start.rows).toHaveLength(start.limit);
    expect(enrichedIds).toHaveLength(1000);
    expect(enrichedIds).not.toContain(itemId(1000));
    expect(calls.filter(({ name }) => name === "read_takeoff_item_table")).toHaveLength(1);
    const pages = [start];
    let offset = start.rows.length;
    while (offset < sectionRows.length) {
      const page = await readRetainedItemPage(PROJECT, offset);
      expect(page.rows.length).toBeGreaterThan(0);
      pages.push(page);
      offset += page.rows.length;
    }
    for (const data of pages) expect(Buffer.byteLength(JSON.stringify({ ok: true, data }))).toBeLessThanOrEqual(3 * 1024 * 1024);
    expect(pages.flatMap(({ rows }) => rows.map(({ itemId }) => itemId))).toEqual(sectionRows.map((row) => row.item_id));
  });

  it.each(["short", "duplicate", "moved", "displaced"])("rejects a %s page", async (defect) => {
    if (defect === "short") tableRows.pop();
    if (defect === "duplicate") tableRows[1] = tableRows[0];
    if (defect === "moved") tableRows[1].matching_items = 3;
    if (defect === "displaced") tableRows[1].page_offset = 100;
    await expect(readRetainedItemPage(PROJECT, 0)).rejects.toMatchObject({ status: 409 });
  });
});

describe("readAffaireItemTable", () => {
  it("only exposes a requested double reading for a current compatible and visible single sheet", async () => {
    const row = tableRow(0);
    tableRows = [row];
    jobRows = [{ id: row.readings[0].job_id, prompt_version: "takeoff-c-postes-v11", objective: ["extract_quantities", "count"],
      sources: [{ document_id: PLAN, document_name: "Plan fictif.pdf", active: true, confirmed: true, kind: "plan",
        revision: "B", source_version: "v1", pages: [1] }] }];
    const load = async () => (await readAffaireItemLine(PROJECT, itemId(0), true, false, false, false, "quantities"))!.line.readings[0].answer;
    expect((await load())?.compareWritten).toBe(true);
    expect((await load())?.verifyOutline).toBeUndefined();
    const hash = "e".repeat(64);
    jobRows[0].sources = [{ ...(jobRows[0].sources as object[])[0], content_hash: hash }];
    jobRows[0].areas = [{ id: PLAN, document_id: PLAN, source_sha256: hash, page: 1, label: "Salle", mode: "include",
      outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }] }];
    expect((await load())?.verifyOutline).toBe(true);
    expect((await readAffaireItemLine(PROJECT, itemId(0)))!.line.readings[0].answer?.compareWritten).toBeUndefined();
    jobRows[0].objective = ["extract_quantities", "measure_area"];
    expect((await load())?.compareWritten).toBeUndefined();
    jobRows[0].objective = ["extract_quantities", "count"];
    visiblePlanFiles = [];
    expect((await load())?.compareWritten).toBeUndefined();
  });

  it("reads the page roles from the sealed job of the exact visible plan", async () => {
    const row = tableRow(0);
    row.readings[0].answer.searched_pages = [1, 2];
    tableRows = [row];
    jobRows = [{ id: row.readings[0].job_id, sources: [
      { document_id: PLAN, document_name: "A.pdf", active: true, confirmed: true, kind: "plan", revision: "B",
        source_version: "v1", pages: [1, 2], drawing_view: { kind: "mixte", pages: [
          { page: 1, kind: "implantation" }, { page: 2, kind: "synoptique" }] } },
    ] }];
    const loadViews = async () => (await readAffaireItemLine(PROJECT, itemId(0), false, false, false, false, true))!.line.readings[0].answer?.drawingPages;
    expect((await readAffaireItemLine(PROJECT, itemId(0)))!.line.readings[0].answer?.drawingPages).toBeUndefined();
    expect(reads).not.toContain("takeoff_jobs");
    const physicalViews = [{ page: 1, kind: "implantation", observed: true }, { page: 2, kind: "synoptique" }];
    expect(await loadViews()).toEqual(physicalViews);
    jobRows[0].sources = [{ ...(jobRows[0].sources as object[])[0], plan_scope: "reference" }];
    expect(await loadViews()).toEqual(physicalViews);
    const detailed = await readAffaireItemLine(PROJECT, itemId(0), false, false, false, false, "quantities");
    expect(detailed!.line.readings[0].answer?.drawingPages).toEqual([{ page: 1, kind: "reference", observed: true }]);
    visiblePlanFiles = [];
    expect(await loadViews()).toBeUndefined();
  });

  it("reads every page of the facets so that a section keeps all its families", async () => {
    const row = (index: number) => tableRow(index, {
      sections: [{ title: "Plomberie" }, { title: `Local ${index}` }], family: `Plomberie / Local ${index}`,
    });
    sectionRows = Array.from({ length: 501 }, (_, index) => row(index));
    tableRows = sectionRows;
    takeoffRows = [];
    const result = await readAffaireItemTable(PROJECT, { ...affaireQuery, filter: { sections: ["Plomberie"] }, limit: 25 }, false, true);
    expect(calls.filter(({ name }) => name === "count_takeoff_item_table")).toHaveLength(2);
    expect(result.facets.families).toHaveLength(501);
    expect(result.facets.sections).toEqual([{ value: "Plomberie", count: 501 }]);
    expect(result.page.total).toBe(501);
  });

  it("gives the origin of the affaire's list, read from its latest revision's sources, only when asked", async () => {
    listSources = { kind: "dpgf", importId: "66666666-6666-4666-8666-666666666666" };
    expect(await readAffaireItemTable(PROJECT, affaireQuery)).not.toHaveProperty("listOrigin");
    expect(await readAffaireItemTable(PROJECT, affaireQuery, false, false, { includeListOrigin: true })).toMatchObject({ listOrigin: "dpgf" });
    expect(await readAffaireItemLine(PROJECT, itemId(0), false, true)).toMatchObject({ listOrigin: "dpgf" });
    expect(await readAffaireItemLine(PROJECT, itemId(0))).not.toHaveProperty("listOrigin");
    listSources = { kind: "template", templateKey: "plomberie" };
    expect(await readAffaireItemTable(PROJECT, affaireQuery, false, false, { includeListOrigin: true })).toMatchObject({ listOrigin: "template" });
    expect(await readAffaireItemLine(PROJECT, itemId(0), false, true)).toMatchObject({ listOrigin: "template" });
  });

  // TI-775: a tab opened before `gap.unit` checks a gap with a strict object of three properties and refuses the whole answer
  // when it carries a fourth; the unit goes only to a client that asks for it, as the list's origin does.
  it("gives the gap of the quantity to retain its unit only when asked, in the shape an earlier client accepts otherwise", async () => {
    seedGapRows();
    const earlierGap = z.object({ quantity: z.number(), percent: z.number().nullable(), requiresReview: z.boolean() }).strict();
    const gaps = (lines: readonly { gap: unknown }[]) => lines.flatMap(({ gap }) => gap ? [gap] : []);
    const earlier = gaps((await readAffaireItemTable(PROJECT, affaireQuery)).page.lines);
    expect(earlier.length).toBeGreaterThan(0);
    for (const gap of earlier) expect(earlierGap.safeParse(gap).success).toBe(true);
    const asked = gaps((await readAffaireItemTable(PROJECT, affaireQuery, false, false, { includeGapUnit: true })).page.lines);
    expect(asked).toHaveLength(earlier.length);
    for (const gap of asked) expect(gap).toHaveProperty("unit", "u");
    expect(earlierGap.safeParse((await readAffaireItemLine(PROJECT, itemId(0)))?.line.gap).success).toBe(true);
    expect((await readAffaireItemLine(PROJECT, itemId(0), false, false, true))?.line.gap).toHaveProperty("unit", "u");
  });

  it("checks for a DPGF quantity across the revision only when requested, including a zero reference", async () => {
    sectionRows = [tableRow(0), tableRow(1, { reference_quantity: 0 })];
    tableRows = [sectionRows[0]];
    expect(await readAffaireItemTable(PROJECT, affaireQuery)).not.toHaveProperty("hasDpgfReference");
    expect(await readAffaireItemTable(PROJECT, affaireQuery, false, false, { includeDpgfReference: true })).toMatchObject({ hasDpgfReference: true });
    sectionRows.pop();
    expect(await readAffaireItemTable(PROJECT, affaireQuery, false, false, { includeDpgfReference: true })).toMatchObject({ hasDpgfReference: false });
  });

  it("pages exactly the highlighted gap lines and locates focus in the filtered order", async () => {
    seedGapRows();
    const full = await readAffaireItemTable(PROJECT, affaireQuery);
    const ids = full.page.lines.filter(({ reasons }) => reasons.includes("dpgf_gap")).map(({ itemId }) => itemId);
    expect(ids).toEqual([itemId(0), itemId(2), itemId(4)]);
    const gapQuery = { ...affaireQuery, filter: { gap: "review" as const }, limit: 2 };
    const first = await readAffaireItemTable(PROJECT, gapQuery);
    expect(first.page).toMatchObject({ total: 3, offset: 0, focusFound: false });
    expect(first.page.lines.map(({ itemId }) => itemId)).toEqual(ids.slice(0, 2));
    const second = await readAffaireItemTable(PROJECT, { ...gapQuery, offset: 2 });
    expect(second.page.lines.map(({ itemId }) => itemId)).toEqual(ids.slice(2));
    expect(second.page).toMatchObject({ total: 3, offset: 2, focusFound: false });
    const focused = await readAffaireItemTable(PROJECT, { ...gapQuery, focusItemId: itemId(4) });
    expect(focused.page).toEqual({ ...second.page, focusFound: true });
    const absent = await readAffaireItemTable(PROJECT, { ...gapQuery, offset: 50, focusItemId: itemId(1) });
    expect(absent.page).toEqual(first.page);
    expect(calls.at(-1)?.args).toMatchObject({ p_offset: 0, p_limit: ITEM_REVIEW_LIMITS.items + 1 });
    expect(calls.at(-1)?.args).not.toHaveProperty("p_focus_item_id");
  });

  it("sorts the whole selection by absolute percentage before slicing and detects a changed reading", async () => {
    seedGapRows();
    tableRows[4].reference_quantity = 0.5;
    const query = { ...affaireQuery, filter: { gap: "review" as const }, gapOrder: "percent" as const, limit: 1 };
    const read = (offset: number) => readAffaireItemTable(PROJECT, { ...query, offset }, false, false, { includeGapVersion: true });
    const first = await read(0);
    expect(first.page.lines[0].itemId).toBe(itemId(4));
    expect(first.gapVersion).toMatch(/^[a-f0-9]{64}$/);
    const second = await read(1);
    expect(second.gapVersion).toBe(first.gapVersion);
    expect(second.page.lines[0].itemId).toBe(itemId(0));
    tableRows[4].reference_quantity = 2;
    expect((await read(1)).gapVersion).not.toBe(first.gapVersion);
    expect(await readAffaireItemTable(PROJECT, query)).not.toHaveProperty("gapVersion");
  });

  it("resolves exact roots using structured sections, including a title that shares a flattened family with a nested path", async () => {
    seedGapRows();
    const nested = await readAffaireItemTable(PROJECT, { ...affaireQuery,
      filter: { sections: ["Plomberie"], families: ["Plomberie / Sanitaires"] } }, false, true);
    expect(nested.facets.sections).toEqual([{ value: "Plomberie", count: 4 }, { value: "Plomberie / Sanitaires", count: 1 }]);
    expect(nested.page.lines.map(({ itemId }) => itemId)).toEqual([itemId(0), itemId(1)]);
    expect(calls.at(-1)?.args).toMatchObject({ p_families: ["Plomberie / Sanitaires"], p_item_ids: [itemId(0), itemId(1)] });
    const literal = await readAffaireItemTable(PROJECT, { ...affaireQuery, filter: { sections: ["Plomberie / Sanitaires"] } });
    expect(literal.page.lines.map(({ itemId }) => itemId)).toEqual([itemId(2)]);
    // Not asked for: a client from before this facet gets the response it knows, and the filter still applies.
    expect(literal.facets).not.toHaveProperty("sections");
    const both = await readAffaireItemTable(PROJECT, { ...affaireQuery, filter: { sections: ["Plomberie", "Plomberie / Sanitaires"] } });
    expect(both.page.total).toBe(5);
    const none = await readAffaireItemTable(PROJECT, { ...affaireQuery, filter: { sections: ["Inconnue"], families: ["Plomberie"] } });
    expect(none.page.total).toBe(0);
    expect(calls.at(-1)?.args.p_families).toEqual([]);
  });

  it("splits a colliding family's count using only the items asked about on the selected plan", async () => {
    seedGapRows();
    tableRows = [sectionRows![2], sectionRows![3]];
    const result = await readAffaireItemTable(PROJECT, { ...affaireQuery, scope: query.scope, filter: { sections: ["Plomberie"] } }, false, true);
    expect(result.facets.sections).toEqual([{ value: "Plomberie", count: 1 }, { value: "Plomberie / Sanitaires", count: 1 }]);
    expect(result.page.lines.map(({ itemId }) => itemId)).toEqual([itemId(3)]);
  });

  it("refuses a gap search over the candidate bound from SQL's count", async () => {
    tableRows = [tableRow(0, { matching_items: ITEM_REVIEW_LIMITS.items + 1 })];
    await expect(readAffaireItemTable(PROJECT, { ...affaireQuery, filter: { gap: "review" } })).rejects.toMatchObject({
      status: 422, code: "TAKEOFF_ITEM_SELECTION_TOO_LARGE", message: "Choisissez une section pour chercher les écarts.",
    });
    expect(reads).not.toContain("takeoff_items");
  });

  it("returns the confirmed plans on both detail reads after a failed attempt with no answer", async () => {
    const failed = { ...tableRow(0).readings[0], unit_state: "failed", reading: "ended", answer: null };
    tableRows = [tableRow(0, { state: "to_measure", answered: 0, ended: 1, decision: "none", readings: [failed] })];
    const confirmed = [PLAN, itemId(5)].map((key, i) => ({ key, name: i ? "Étage" : "RDC", location: null }));
    vi.mocked(readFirstMeasurePlans).mockResolvedValue(confirmed);
    const page = await readAffaireItemTable(PROJECT, { ...query, scope: { kind: "affaire" }, filter: {} }, true);
    const single = await readAffaireItemLine(PROJECT, itemId(0), true);
    expect([page.plans, single?.plans]).toEqual([confirmed, confirmed]);
  });

  it("asks the database for the page in the scope, filtered and focused, and its facets: nothing is filtered here", async () => {
    await readAffaireItemTable(PROJECT, query);
    expect(calls.find(({ name }) => name === "read_takeoff_item_table")?.args).toEqual({ p_tenant_id: TENANT, p_project_id: PROJECT,
      p_plan_logical_id: PLAN, p_states: ["measured"], p_families: ["Plomberie"], p_locations: ["A|RDC"], p_decisions: ["pending"],
      p_focus_item_id: itemId(1), p_offset: 0, p_limit: 50 });
    expect(calls.find(({ name }) => name === "count_takeoff_item_table")?.args).toEqual({ p_tenant_id: TENANT, p_project_id: PROJECT,
      p_plan_logical_id: PLAN });
  });

  it("keeps the database's state and decision, and finds the anomalies of the positive rows read for the page", async () => {
    const table = await readAffaireItemTable(PROJECT, { ...query, scope: { kind: "affaire" }, filter: {}, focusItemId: null });
    expect(table.page.lines.map(({ state, decision }) => [state, decision])).toEqual([["measured", "pending"], ["measured", "pending"]]);
    // Row 0's confidence is below the tenant's threshold: its answer is not accepted in bulk.
    expect(table.page.lines[0].readings[0].answer?.anomalies).toEqual(["low_confidence"]);
    expect(table.page.lines[0].eligibility.accept_measured).toEqual({ eligible: false, reason: "anomaly" });
    expect(table.page.lines[0].readings[0]).toMatchObject({ planKey: PLAN, planName: "Plan RDC", location: "A · RDC" });
    expect(table.facets).toMatchObject({ states: { measured: 1 }, families: [{ value: "Plomberie", count: 2 }],
      locations: [{ value: "A|RDC", label: "A · RDC", count: 2 }], plans: [{ key: PLAN, name: "Plan RDC", count: 2 }] });
    expect(table.page).toMatchObject({ total: 2, offset: 0, limit: 50, focusFound: false });
    expect(table.canReview).toBe(true);
  });

  it("reads a bounded number of statements for a page, whatever the length of the list", async () => {
    await readAffaireItemTable(PROJECT, { ...query, scope: { kind: "affaire" }, filter: {}, focusItemId: null });
    expect(calls.map(({ name }) => name).sort()).toEqual(["count_takeoff_item_table", "read_takeoff_item_table"]);
    expect(reads.sort()).toEqual(["takeoff_count_answer_states", "takeoff_item_vertical_parts", "takeoff_items", "takeoff_list_revisions"]);
  });

  it("reads the first page when the address names a page past the end", async () => {
    tableRows = [tableRow(0, { page_offset: 0 })];
    const table = await readAffaireItemTable(PROJECT, { ...query, scope: { kind: "affaire" }, filter: {}, focusItemId: null, offset: 100 });
    expect(calls.filter(({ name }) => name === "read_takeoff_item_table").map(({ args }) => args.p_offset)).toEqual([100, 0]);
    expect(table.page.lines).toHaveLength(1);
  });
});

describe("a new measure of a plan after its answer", () => {
  // The pair's latest job asked is a later one than its answer's: a new measure of the item on that plan.
  const LATER = "66666666-6666-4666-8666-666666666666";
  const laterReading = (index: number, unit: string) => tableRow(index, { readings: [{ ...tableRow(index).readings[0], job_id: LATER,
    unit_state: unit, reading: "answered" }] });

  it("shows the earlier answer, and that the new measure did not end, with its reason in French", async () => {
    tableRows = [laterReading(1, "failed")];
    jobRows = [{ id: LATER, error_code: "AI_PROVIDER" }];
    const line = (await readAffaireItemLine(PROJECT, itemId(1)))!.line;
    expect(line.readings[0].answer?.outcome).toBe("not_found");
    expect(line.readings[0].attempt).toEqual({ unit: "failed", reason: "Le service d’analyse n’a pas pu terminer le métré." });
    expect(reads).toContain("takeoff_jobs");
  });

  it("gives a reason of its own words, never an internal code, for a failure the screen does not name", async () => {
    tableRows = [laterReading(1, "failed")];
    jobRows = [{ id: LATER, error_code: "TAKEOFF_SOMETHING_INTERNAL" }];
    expect((await readAffaireItemLine(PROJECT, itemId(1)))!.line.readings[0].attempt)
      .toEqual({ unit: "failed", reason: "L’analyse a été interrompue pour une raison non répertoriée." });
  });

  it("says a new measure still runs, and reads no job for it; none when the answer is the latest reading", async () => {
    tableRows = [laterReading(1, "running")];
    expect((await readAffaireItemLine(PROJECT, itemId(1)))!.line.readings[0].attempt).toEqual({ unit: "running", reason: null });
    tableRows = [tableRow(1)];
    expect((await readAffaireItemLine(PROJECT, itemId(1)))!.line.readings[0].attempt).toBeNull();
    expect(reads).not.toContain("takeoff_jobs");
  });
});

describe("one item on its own", () => {
  it("reads it outside any filter, and answers null when the list does not hold it", async () => {
    tableRows = [tableRow(1)];
    const released = await readAffaireItemLine(PROJECT, itemId(1));
    expect(released?.line.itemId).toBe(itemId(1));
    expect(released).not.toHaveProperty("listRevisionId");
    expect(await readAffaireItemLine(PROJECT, itemId(1), true)).toHaveProperty("listRevisionId");
    expect(calls.find(({ name }) => name === "read_takeoff_item_table")?.args).toMatchObject({ p_item_ids: [itemId(1)] });
    tableRows = [];
    expect(await readAffaireItemLine(PROJECT, itemId(9))).toBeNull();
  });
});

describe("freezeAffaireItemSelection", () => {
  it("freezes the same filtered set as the table across every page, with targets for only those items", async () => {
    seedGapRows();
    const filter = { sections: ["Plomberie"], gap: "review" as const };
    const table = await readAffaireItemTable(PROJECT, { ...affaireQuery, filter });
    const selection = await freezeAffaireItemSelection(PROJECT, { scope: affaireQuery.scope, entryPlans: true,
      selection: { kind: "filter", filter } });
    expect(selection.items.map(({ itemId }) => itemId)).toEqual([itemId(0), itemId(4)]);
    expect(selection.items.map(({ target }) => target)).toEqual(table.page.lines.map(({ targets }) => targets));
    expect(selection.count).toBe(table.page.total);
    const commandBase = { command_version: 1, scope: affaireQuery.scope };
    const targets = selection.items.map(({ target }) => target);
    const item_ids = selection.items.map(({ itemId }) => itemId);
    const seen = { list_revision_id: table.list?.revisionId, targets };
    const commands = [
      [itemReviewCommandSchema, { ...commandBase, gesture: "set_aside", intent_key: PROJECT, targets, reason: "other", note: "Essai" }],
      [itemRemeasurePreviewRequestSchema, { ...commandBase, item_ids, seen }],
      [itemRemeasureCommandSchema, { ...commandBase, item_ids, seen, intent_key: PROJECT, plan_keys: [PLAN],
        preview_digest: "a".repeat(64), setting: null }],
    ] as const;
    for (const [schema, command] of commands) {
      expect(schema.safeParse(command).success).toBe(true);
      expect(schema.safeParse({ ...command, filter }).success).toBe(false);
    }
  });

  it("also refuses an oversized gap scope when freezing it", async () => {
    tableRows = [tableRow(0, { matching_items: ITEM_REVIEW_LIMITS.items + 1 })];
    await expect(freezeAffaireItemSelection(PROJECT, { scope: affaireQuery.scope, selection: { kind: "filter", filter: { gap: "review" } } }))
      .rejects.toMatchObject({ status: 422, code: "TAKEOFF_ITEM_SELECTION_TOO_LARGE", message: "Choisissez une section pour chercher les écarts." });
  });

  it("keeps plan and whole entry facts distinct and preserves the 0.9.0 response bytes", async () => {
    const row = tableRow(1);
    const entry = { item_id: row.item_id, plan_logical_id: PLAN, quantity: 2, unit: "u", category: "site_survey",
      note: "Deux sur le plan", actor_id: MEMBER, entered_at: "2026-11-22T09:00:00Z", revision: 3, included: true };
    tableRows = [{ ...row, state: "not_found", entry, readings: [{ ...row.readings[0], entry }] }];
    const request = { scope: query.scope, selection: { kind: "items" as const, itemIds: [row.item_id] } };
    const legacy = await freezeAffaireItemSelection(PROJECT, request);
    expect(JSON.stringify(legacy)).toEqual(JSON.stringify({ count: 1, items: [{ itemId: row.item_id, label: row.label,
      target: { itemId: row.item_id, entryRevision: 3, answers: [{ answerId: answer(1, "not_found").answer_id,
        answerRevision: "a".repeat(64), decisionRevision: 0, entryRevision: 0, marksRevision: 0 }] },
      eligible: ["set_aside", "enter_quantity", "remeasure"] }],
      eligible: { accept_measured: 0, set_aside: 1, reinstate: 0, enter_quantity: 1, include_entry: 0, remeasure: 1 }, missing: [] }));
    const facts = async () => (await freezeAffaireItemSelection(PROJECT, { ...request, entryPlans: true })).items[0];
    expect(await facts()).toMatchObject({ wholeEntry: null, entryPlans: [{ key: PLAN, entry: { quantity: 2, author: "Léa Martin" } }] });
    wholeEntries = [{ ...entry, plan_logical_id: null, quantity: 7, note: "Total chantier", revision: 9 }];
    expect(await facts()).toMatchObject({ wholeEntry: { quantity: 7, note: "Total chantier", revision: 9, author: "Léa Martin" },
      entryPlans: [{ entry: { quantity: 2, revision: 3 } }] });
  });

  it("excludes an in-flight remeasure despite its earlier answer and explains the missing destination", async () => {
    const row = tableRow(1);
    const old = { ...row.readings[0].answer, outcome: "uncertain", reason_code: "QUALIFIER_UNREADABLE" };
    tableRows = [{ ...row, state: "reading", answered: 0, in_flight: 1, readings: [{ ...row.readings[0],
      answer: old, reading: "in_flight", unit_state: "running", job_id: itemId(82) }] }];
    const result = await freezeAffaireItemSelection(PROJECT, { scope: { kind: "affaire" },
      selection: { kind: "items", itemIds: [row.item_id] }, entryPlans: true });
    expect(result.items[0].entryPlans).toMatchObject([{ name: "Plan RDC", eligible: false, reason: "Lecture en cours" }]);
  });

  it("refuses a selection above its bound, never cuts it", async () => {
    tableRows = Array.from({ length: ITEM_REVIEW_LIMITS.items + 1 }, (_, index) => tableRow(index));
    await expect(freezeAffaireItemSelection(PROJECT, { scope: { kind: "affaire" }, selection: { kind: "filter", filter: {} } }))
      .rejects.toMatchObject({ status: 422, code: "TAKEOFF_ITEM_SELECTION_TOO_LARGE" });
  });

  it("refuses 1 001 matching items from the count the database gives, before building anything", async () => {
    // The Data API gives 1 000 rows at most: the 1 001st is only in the count.
    tableRows = Array.from({ length: ITEM_REVIEW_LIMITS.items }, (_, index) => tableRow(index, { matching_items: ITEM_REVIEW_LIMITS.items + 1 }));
    await expect(freezeAffaireItemSelection(PROJECT, { scope: { kind: "affaire" }, selection: { kind: "filter", filter: {} } }))
      .rejects.toMatchObject({ status: 422, code: "TAKEOFF_ITEM_SELECTION_TOO_LARGE" });
    expect(reads).not.toContain("takeoff_items");
  });

  it("freezes the items named, and names those no longer in the list", async () => {
    tableRows = [tableRow(1)];
    // Lot 5: the answer's counted marks are at revision 3; the selection carries it, for an acceptance to compare.
    marksStates = [{ answer_id: "00000000-0000-4000-b000-000000000001", revision: 3 }];
    const frozen = await freezeAffaireItemSelection(PROJECT, { scope: { kind: "affaire" },
      selection: { kind: "items", itemIds: [itemId(1), itemId(9)] } });
    expect(frozen).toMatchObject({ count: 1, missing: [itemId(9)], items: [{ itemId: itemId(1), label: "Poste 1" }] });
    expect(frozen.items[0]!.target.answers).toEqual([expect.objectContaining({ answerId: "00000000-0000-4000-b000-000000000001",
      marksRevision: 3 })]);
    expect(calls.find(({ name }) => name === "read_takeoff_item_table")?.args).toMatchObject({ p_item_ids: [itemId(1), itemId(9)],
      p_limit: ITEM_REVIEW_LIMITS.items + 1 });
  });
});

describe("the history of a line", () => {
  it("reads its journal by pages, newest first, only the line's, with the authors' names", async () => {
    const event = (id: number, extra: Record<string, unknown> = {}) => ({ id, tenant_id: TENANT, project_id: PROJECT, item_id: itemId(1),
      event: id % 2 ? "set_aside" : "reinstated", plan_logical_id: PLAN, takeoff_item_id: null, before: { kind: "set_aside" },
      after: { kind: "none" }, actor_id: MEMBER, at: "2026-11-22T09:00:00Z", ...extra });
    // 21 events of the line, stored out of order, and newer ones of another line, another affaire and another tenant.
    const own = [7, 21, 3, 14, 1, 18, 10, 5, 20, 12, 16, 2, 9, 19, 4, 11, 15, 6, 17, 8, 13].map((id) => event(id));
    events = [event(40, { item_id: itemId(2) }), ...own.slice(0, 10), event(41, { project_id: "99999999-9999-4999-8999-999999999999" }),
      ...own.slice(10), event(42, { tenant_id: "88888888-8888-4888-8888-888888888888" })];
    const first = await readAffaireItemHistory(PROJECT, itemId(1), { offset: 0, limit: 20 });
    expect(first).toMatchObject({ itemId: itemId(1), offset: 0, limit: 20, hasMore: true, names: { [MEMBER]: "Léa Martin" } });
    expect(first.events.map(({ id }) => id)).toEqual(Array.from({ length: 20 }, (_, index) => 21 - index));
    expect(first.events[0]).toMatchObject({ id: 21, event: "set_aside", planKey: PLAN, actorId: MEMBER });
    const second = await readAffaireItemHistory(PROJECT, itemId(1), { offset: 20, limit: 20 });
    expect(ranges).toEqual([[0, 20], [20, 40]]);
    expect(second).toMatchObject({ offset: 20, hasMore: false });
    expect(second.events.map(({ id }) => id)).toEqual([1]);
  });
});

describe("uncertain readings", () => {
  const observation = (page: number, evidence: string, quantity: number | null = null) => ({
    ...answer(0, "measured").observations[0], observation_id: rowId(page), ordinal: page, role: "candidate", page,
    evidence, quantity, unit: quantity === null ? null : "ml", chunk_id: "f1-b1", takeoff_item_id: null,
  });

  async function readUncertain(stored: Record<string, unknown>) {
    const base = tableRow(0);
    tableRows = [tableRow(0, { expected_unit: "ml", state: "uncertain", readings: [{ ...base.readings[0],
      answer: { ...answer(0, "not_found"), outcome: "uncertain", searched_pages: [1, 2], ...stored } }] })];
    return (await readAffaireItemTable(PROJECT, { ...query, filter: {} })).page.lines[0].readings[0].answer!;
  }

  it("locates the obstacle from its evidence and keeps an ambiguous reason unlocated", async () => {
    const observations = [observation(1, "Repère de renvoi"), observation(2, "Diamètre illisible page 2.")];
    for (const [text, page] of [["Diamètre illisible page 2.", 2], ["Vérifier le diamètre.", null]] as const) {
      const reading = await readUncertain({ observations, reasons: [{ code: "QUALIFIER_UNREADABLE", by: "model", text, chunk_id: "f1-b1" }] });
      expect(describeItemUncertainty(reading, "ml", false)).toMatchObject({ obstacle: text, page,
        label: page === null ? "Vérifier le plan" : "Vérifier le plan · page 2" });
    }
  });

  it.each([
    ["QUALIFIER_UNREADABLE", "Le diamètre du tronçon B en page 2 reste illisible."],
    ["SCALE_UNKNOWN", "Le tronçon B en page 2 n’a ni cote ni échelle."],
  ])("does not route %s to the page of a separate figure", async (code, text) => {
    const reading = await readUncertain({ candidate_quantity: 3, candidate_unit: "ml",
      observations: [observation(1, "Cote de 3 ml du tronçon A.", 3)],
      reasons: [{ code, by: "model", text, chunk_id: "f1-b1" }] });

    expect(reading.uncertainty?.reasons).toEqual([{ code, by: "model", text, page: null }]);
    expect(describeItemUncertainty(reading, "ml", true)).toMatchObject({ obstacle: text, action: "check",
      candidate: "Quantité provisoire · 3 ml", page: null, label: "Vérifier le plan" });
  });

  it("offers consultation on the page of the missing scale", async () => {
    const text = "Aucune cote sur le tronçon.";
    const reading = await readUncertain({ observations: [observation(2, text)],
      reasons: [{ code: "SCALE_UNKNOWN", by: "model", text, chunk_id: "f1-b1" }] });
    expect(describeItemUncertainty(reading, "ml", true)).toMatchObject({ action: "check", page: 2, label: "Vérifier le plan · page 2" });
  });

  it("labels a candidate partial when the worker excluded a distinct reading in the same fragment", async () => {
    const reading = await readUncertain({ candidate_quantity: 3, candidate_unit: "ml", observations: [
      observation(1, "Tronçon à l’axe", 3), observation(2, "Tronçon au nu", 8),
    ], reasons: [{ code: "UNIT_OR_BASIS_UNCLEAR", by: "model", text: "Bases différentes.", chunk_id: "f1-b1" },
      { code: "CANDIDATE_PARTIAL", by: "worker", text: null, chunk_id: null }] });
    expect(describeItemUncertainty(reading, "ml", true).candidate).toBe("Quantité provisoire partielle · 3 ml");
  });

  it("withholds the excerpt, pages and gesture when this member cannot read the sealed copy", async () => {
    visiblePlanFiles = [];
    const hidden = "Repère fictif à accès restreint";
    const stored = { reason_code: "BASIS_UNSTATED", observations: [observation(2, hidden)],
      reasons: [{ code: "BASIS_UNSTATED", by: "worker", text: null, chunk_id: "f1-b1" }] };
    const reading = await readUncertain(stored);
    expect(JSON.stringify(reading)).not.toContain(hidden);
    expect(describeItemUncertainty(reading, "ml", false)).toMatchObject({ action: "unavailable", page: null,
      obstacle: "Le motif détaillé est réservé aux lecteurs de ce plan." });
    expect(reading).toMatchObject({ searchedPages: [], unreadablePages: [], observations: [] });
    expect(calls).toContainEqual({ name: "can_access_takeoff_project", args: { p_project_id: PROJECT, p_tenant_id: TENANT } });
    visiblePlanFiles = [PLAN];
    const visible = await readUncertain(stored);
    expect(describeItemUncertainty(visible, "ml", false)).toMatchObject({ obstacle: hidden, page: 2 });
  });
});

describe("a poste's vertical part (lot 2c)", () => {
  const PART = "66666666-6666-4666-8666-000000000001";
  /** A row of public.takeoff_item_vertical_parts: 2 u of slabs, for the whole affaire. */
  const part = (index: number, extra: Record<string, unknown> = {}) => ({ id: PART, tenant_id: TENANT, project_id: PROJECT,
    item_id: itemId(index), active: true, revision: 2, measure: "slabs", quantity: 2, unit: "u", scope_kind: "all", shaft_id: null,
    shaft_number: null, shaft_label: null, lines: [{ nature: "EU", material_key: "pvc", diameter_key: "ø:100", material: "PVC",
      diameter: "Ø100" }], verticals_count: 2, left_out_count: 0, register_revision: 3, stack_revision: 1, list_revision: 2,
    set_by: MEMBER, set_at: "2026-12-09T08:00:00Z", ...extra });
  const measuredRow = (index: number, reference: number | null) => tableRow(index, { reference_quantity: reference, origin_kind: "dpgf",
    readings: [{ ...tableRow(index).readings[0], answer: answer(index, "measured") }] });

  beforeEach(() => {
    tableRows = [measuredRow(0, 5), measuredRow(1, 5)];
    takeoffRows = [0, 1].map((index) => ({ ...takeoffRows[0], id: rowId(index) }));
    verticalParts = [part(1)];
  });

  it("reads the parts of every poste of the set read, and adds the part to the plans' measures in the affaire's scope", async () => {
    const page = await readAffaireItemTable(PROJECT, affaireQuery, false, false, { includeVerticalPart: true });
    const [first, second] = page.page.lines;
    expect(first.verticalPart).toBeUndefined();
    expect(first.retained).toBeNull();
    expect(second.verticalPart).toMatchObject({ quantity: 2, unit: "u", status: "counted", scope: { kind: "all" },
      lines: [{ nature: "EU", materialKey: "pvc", diameterKey: "ø:100", material: "PVC", diameter: "Ø100" }] });
    expect(second.retained).toEqual({ quantity: 2, unit: "u", source: "entered", partial: true });
    // 3 measured + 2 = 5: no gap to review; the other poste, 3 against 5, has one.
    expect(second.gap).toMatchObject({ quantity: 0, requiresReview: false });
    expect(first.gap).toMatchObject({ quantity: -2, requiresReview: true });
    expect(second.targets.verticalRevision).toBe(2);
  });

  it("judges the gap filter with the part, before the page is cut", async () => {
    const gaps = await readAffaireItemTable(PROJECT, { ...affaireQuery, filter: { gap: "review" } }, false, false,
      { includeVerticalPart: true });
    expect(gaps.page.lines.map(({ itemId }) => itemId)).toEqual([itemId(0)]);
    expect(gaps.page.total).toBe(1);
  });

  it("gives the part and its revision only to a client that asks for them, in the shape an earlier client accepts", async () => {
    const earlier = await readAffaireItemTable(PROJECT, affaireQuery);
    for (const line of earlier.page.lines) {
      expect(line).not.toHaveProperty("verticalPart");
      expect(line.targets).not.toHaveProperty("verticalRevision");
    }
    // The total still counts the part: what the poste retains does not depend on the client.
    expect(earlier.page.lines[1].retained?.quantity).toBe(2);
    // One poste on its own: the mock's table answers the postes it holds, whatever the ids asked.
    tableRows = [measuredRow(1, 5)];
    expect((await readAffaireItemLine(PROJECT, itemId(1)))?.line).not.toHaveProperty("verticalPart");
    const asked = await readAffaireItemLine(PROJECT, itemId(1), false, false, false, true);
    expect(asked?.line).toMatchObject({ verticalPart: { revision: 2 }, targets: { verticalRevision: 2 } });
  });

  it("reads no part in a plan's scope: it belongs to no plan", async () => {
    const plan = await readAffaireItemTable(PROJECT, { ...query, filter: {}, focusItemId: null }, false, false, { includeVerticalPart: true });
    expect(reads).not.toContain("takeoff_item_vertical_parts");
    expect(plan.page.lines[1]).not.toHaveProperty("verticalPart");
    expect(plan.page.lines[1].retained).toBeNull();
  });

  it("freezes the part's revision with a selection that asks for it, and keeps a withdrawn part's revision", async () => {
    verticalParts = [part(1, { active: false, revision: 3 })];
    const request = { scope: { kind: "affaire" as const }, selection: { kind: "items" as const, itemIds: [itemId(0), itemId(1)] } };
    const earlier = await freezeAffaireItemSelection(PROJECT, request);
    expect(earlier.items.map(({ target }) => target)).not.toContainEqual(expect.objectContaining({ verticalRevision: expect.anything() }));
    const asked = await freezeAffaireItemSelection(PROJECT, { ...request, verticalPart: true });
    expect(asked.items.map(({ target }) => target.verticalRevision)).toEqual([undefined, 3]);
  });

  it("refuses a part it cannot read rather than leave it out of the total", async () => {
    verticalParts = [part(1, { scope_kind: "shaft" })];
    await expect(readAffaireItemTable(PROJECT, affaireQuery)).rejects.toThrow("Part verticale du poste illisible.");
  });
});

describe("the history of a poste with its vertical part", () => {
  const review = (id: number, at: string) => ({ id, tenant_id: TENANT, project_id: PROJECT, item_id: itemId(1), event: "accepted",
    plan_logical_id: PLAN, takeoff_item_id: null, before: null, after: { kind: "accepted" }, actor_id: MEMBER, at });
  const vertical = (id: number, action: string, at: string, extra: Record<string, unknown> = {}) => ({ id, tenant_id: TENANT,
    project_id: PROJECT, item_id: itemId(1), part_id: "66666666-6666-4666-8666-000000000001", revision: id, action,
    before: null, after: { quantity: 2, unit: "u" }, actor_id: MEMBER, at, ...extra });
  const minute = (value: number) => `2026-12-09T08:${String(value).padStart(2, "0")}:00Z`;

  beforeEach(() => {
    // Both journals number their events from 1: the same ids, told apart by their source.
    events = [review(1, minute(1)), review(2, minute(4)), review(3, minute(6)), review(4, minute(6))];
    verticalEvents = [vertical(1, "set", minute(2)), vertical(2, "updated", minute(5)), vertical(3, "withdrawn", minute(6)),
      vertical(9, "set", minute(9), { item_id: itemId(2) }), vertical(10, "set", minute(9), { project_id: OTHER_PROJECT })];
  });

  it("merges both journals before the page is cut, newest first, in one total order", async () => {
    const first = await readAffaireItemHistory(PROJECT, itemId(1), { offset: 0, limit: 3, verticalPart: true });
    const keys = (page: typeof first) => page.events.map(({ source, id, event }) => `${source}:${id}:${event}`);
    expect(keys(first)).toEqual(["vertical:3:vertical_withdrawn", "review:4:accepted", "review:3:accepted"]);
    expect(first.hasMore).toBe(true);
    const second = await readAffaireItemHistory(PROJECT, itemId(1), { offset: 3, limit: 3, verticalPart: true });
    expect(keys(second)).toEqual(["vertical:2:vertical_updated", "review:2:accepted", "vertical:1:vertical_set"]);
    expect(second.hasMore).toBe(true);
    const third = await readAffaireItemHistory(PROJECT, itemId(1), { offset: 6, limit: 3, verticalPart: true });
    expect(keys(third)).toEqual(["review:1:accepted"]);
    expect(third.hasMore).toBe(false);
  });

  it("gives an earlier client the review journal alone, in its shape", async () => {
    const earlier = await readAffaireItemHistory(PROJECT, itemId(1), { offset: 0, limit: 20 });
    expect(earlier.events.map(({ id }) => id)).toEqual([4, 3, 2, 1]);
    for (const event of earlier.events) expect(event).not.toHaveProperty("source");
    expect(reads).not.toContain("takeoff_item_vertical_part_events");
  });
});
