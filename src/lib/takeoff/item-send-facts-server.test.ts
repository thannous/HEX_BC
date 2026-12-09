import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/takeoff/item-list-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/item-list-server")>(),
  readSealedItemListItems: vi.fn(),
}));

import { readManualAnswerItems, readSealedItemListItems } from "@/lib/takeoff/item-list-server";
import { readItemSendFacts } from "@/lib/takeoff/item-send-facts-server";

// « Nouveau poste » (2026-12-09): a plan whose analysis holds a manual answer. Its poste is in no sealed list; before the
// fix the send's scope came from the sealed list alone and every preview of the plan failed (« Une réponse porte sur un
// poste hors de la portée scellée de ce plan »). Fictional identifiers.

const TENANT = "11111111-1111-4111-8111-111111111111";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const JOB = "44444444-4444-4444-8444-444444444444";
const SEALED = "66666666-6666-4666-8666-666666666661";
const ADDED = "66666666-6666-4666-8666-666666666662";
const LAVABO = "99999999-9999-4999-8999-999999999991";
const SIPHON = "99999999-9999-4999-8999-999999999993";
const MANUAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

const answer = (itemId: string, answerId: string, outcome: string) => ({ item_id: itemId, answer_id: answerId, revision: "r",
  outcome, current: true, searched_pages: [2], observations: [], decision: null, entry: null });

function member() {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    takeoff_item_answers: [{ id: MANUAL, item_id: SIPHON, list_revision_id: ADDED, tenant_id: TENANT, project_id: PROJECT }],
    takeoff_list_revision_entries: [
      { revision_id: SEALED, item_id: SIPHON, label: "Ailleurs", tenant_id: TENANT, project_id: PROJECT },
      { revision_id: ADDED, item_id: SIPHON, source_key: "manual:siphon", label: "Siphon de sol", expected_unit: "u",
        measurement_basis: null, qualifiers: {}, sections: [{ id: "postes-ajoutes", title: "Postes ajoutés", order: 1000000 }],
        synonyms: [], origin: { kind: "manual", intentId: "abababab-abab-4bab-8bab-ababababab01", addedBy: TENANT,
          addedAt: "2026-12-09T08:00:00.000Z", addedInRevision: 4 }, reference_quantity: null, tenant_id: TENANT, project_id: PROJECT },
    ],
  };
  const from = (table: string) => {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: (tables[table] ?? [])
        .filter((row) => filters.every((filter) => filter(row))), error: null }).then(resolve),
    };
    return builder;
  };
  const rpc = async () => ({ data: { state: "stored", list_revision_id: SEALED, unit_pages: [2],
    answers: [answer(LAVABO, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", "measured"), answer(SIPHON, MANUAL, "uncertain")],
    affaire_entries: [] }, error: null });
  return { supabase: { from, rpc }, tenantId: TENANT, userId: TENANT } as never;
}

describe("readItemSendFacts", () => {
  it("reads a manual answer's poste from the revision that made it, after the sealed list, and puts it in the plan's scope", async () => {
    vi.mocked(readSealedItemListItems).mockResolvedValue([{ id: LAVABO, label: "Lavabo", expectedUnit: "u", measurementBasis: null,
      qualifiers: {}, sections: [], synonyms: [], referenceQuantity: null,
      origin: { kind: "template", templateId: "plomberie", version: 1, familyId: "sanitaires", lineId: "lavabo" } }] as never);
    const facts = await readItemSendFacts(member(), { jobId: JOB, projectId: PROJECT, list: { revisionId: SEALED, revision: 3, itemCount: 1 } });
    if (facts.state !== "stored") throw new Error("stored facts expected");
    expect(facts.reading.items.map(({ id, label }) => [id, label])).toEqual([[LAVABO, "Lavabo"], [SIPHON, "Siphon de sol"]]);
    expect(facts.reading.items[1]?.sections).toEqual([{ id: "postes-ajoutes", title: "Postes ajoutés", order: 1000000 }]);
    expect(facts.reading.scope).toEqual([LAVABO, SIPHON]);
  });
});

describe("readManualAnswerItems", () => {
  it("finds each manual poste's own entry when the revisions crossed with the items exceed the API's 1,000 rows", async () => {
    const count = 60;
    const id = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
    // Poste n is created by revision n, which also holds every poste added before it: 1,830 rows crossed.
    const answers = Array.from({ length: count }, (_, n) => ({ id: id("aaaaaaaa", n), item_id: id("bbbbbbbb", n),
      list_revision_id: id("cccccccc", n), tenant_id: TENANT, project_id: PROJECT }));
    const entries = answers.flatMap((answer, n) => answers.slice(0, n + 1).map((earlier) => ({ revision_id: answer.list_revision_id,
      item_id: earlier.item_id, source_key: `manual:${earlier.item_id}`, label: `Poste ${earlier.item_id}`, expected_unit: "u",
      measurement_basis: null, qualifiers: {}, sections: [], synonyms: [], reference_quantity: null, tenant_id: TENANT, project_id: PROJECT,
      origin: { kind: "manual", intentId: earlier.id, addedBy: TENANT, addedAt: "2026-12-09T08:00:00.000Z", addedInRevision: n + 1 } })));
    const tables: Record<string, Array<Record<string, unknown>>> = { takeoff_item_answers: answers, takeoff_list_revision_entries: entries };
    const from = (table: string) => {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
        in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
        // PostgREST answers 1,000 rows at most (supabase/config.toml max_rows).
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: (tables[table] ?? [])
          .filter((row) => filters.every((filter) => filter(row))).slice(0, 1000), error: null }).then(resolve),
      };
      return builder;
    };
    const items = await readManualAnswerItems({ from } as never, { tenantId: TENANT, projectId: PROJECT,
      answerIds: answers.map(({ id: answerId }) => answerId) });
    expect(entries.length).toBeGreaterThan(1000);
    expect(items.map(({ id: itemId }) => itemId)).toEqual(answers.map(({ item_id }) => item_id));
  });
});
