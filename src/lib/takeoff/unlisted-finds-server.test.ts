import { beforeEach, describe, expect, it, vi } from "vitest";

// The ouvrages seen outside the list, read for the poste's detail on one reading of one plan instead of the whole affaire.
// Ways the narrowed read could differ from the affaire's: a page a later reading of the plan replaced shown again, a
// designation decided on another reading of the plan offered again, another reading's finds or decisions shown, the plan's
// notices lost. Its answer must be the affaire's, cut to that reading (its finds and decisions) and that plan (its
// notices), read from that plan's rows only. Fictional rows.

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
type Read = { table: string; columns: string; filters: Array<[string, string, unknown]> };
const db = vi.hoisted(() => ({ reads: [] as Read[], member: null as unknown, service: null as unknown }));

const T = "a1000000-0000-4000-8000-000000000001";
const P = "b1000000-0000-4000-8000-000000000001";
const U = "c1000000-0000-4000-8000-000000000001";
const [J1, J2, J3] = [1, 2, 3].map((n) => `e1000000-0000-4000-8000-00000000000${n}`);
const [PLAN_A, PLAN_B] = [1, 2].map((n) => `d1000000-0000-4000-8000-00000000000${n}`);
const [FILE_A, FILE_B] = [1, 2].map((n) => `f1000000-0000-4000-8000-00000000000${n}`);

vi.mock("@/lib/affaires/access-server", () => ({
  requireAffaireAccess: async () => ({ context: { tenantId: T, userId: U, supabase: db.member }, project: { id: P } }),
}));
vi.mock("@/lib/takeoff/feature-flags", () => ({ assertTakeoffEnabled: async () => undefined }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => db.service }));
vi.mock("@/lib/takeoff/source-visibility-server", () => ({ readTakeoffVisibleSources: async () => "all" }));
vi.mock("@/lib/takeoff/item-list-server", async (original) => ({
  ...await original<typeof import("@/lib/takeoff/item-list-server")>(),
  readItemListOverview: async () => ({ revisionId: "rev", revision: 3, sections: [], originLine: null }),
  memberNames: async () => ({ [U]: "Membre fictif" }),
}));
vi.mock("@/lib/takeoff/request-activity", () => ({
  // The manifest of each fictional request: one unit reading one plan.
  parseTakeoffRequestManifest: (raw: { plan: string; file: string }) => ({
    units: [{ key: "unit", plans: ["plan"], pages: [] }],
    plans: new Map([["plan", { planFileId: raw.file, logicalId: raw.plan, documentId: raw.plan, name: `Plan ${raw.plan.slice(-1)}`,
      pages: [], pageCount: 2 }]]),
  }),
}));

import { designationKey } from "@/lib/takeoff/unlisted-finds";
import { readUnlistedFinds } from "@/lib/takeoff/unlisted-finds-server";

const finding = (page: number, designation: string) => ({ page, designation, evidence: `Vu sur la page ${page}.` });
// Newest first, as the publications are read: J3 read the whole list on plan A after J1, replacing its page 1.
const publication = (job: string, plan: string, file: string, pages: number[], answers: number, findings: Row[]) => ({
  tenant_id: T, project_id: P, job_id: job, launch_unit_key: "unit", answer_count: answers, pages, unlisted_findings: findings,
  takeoff_launch_requests: { manifest: { plan, file } }, takeoff_list_revisions: { item_count: 5 }, takeoff_results: { warnings: [] },
});
const decision = (id: string, job: string, index: number, plan: string, designation: string) => ({ id, tenant_id: T, project_id: P,
  job_id: job, finding_index: index, plan_logical_id: plan, plan_file_id: plan === PLAN_A ? FILE_A : FILE_B, intake_document_id: plan,
  plan_name: "Plan", page: 2, evidence: "Vu.", designation, designation_key: designationKey(designation), reason: "outside_scope",
  detail: null, item_id: null, decided_by: U, decided_at: "2026-12-01T10:00:00.000Z", undone_at: null });

const tables: Record<string, Row[]> = {
  takeoff_item_answer_publications: [
    publication(J3, PLAN_A, FILE_A, [1], 5, [finding(1, "Garde-corps")]),
    publication(J1, PLAN_A, FILE_A, [1, 2], 2, [finding(1, "Linteau"), finding(2, "Trappe de visite"), finding(2, "Garde-corps"),
      finding(2, "Porte coupe-feu")]),
    publication(J2, PLAN_B, FILE_B, [1], 2, [finding(1, "Regard"), finding(1, "Caniveau")]),
  ],
  takeoff_find_decisions: [
    decision("10000000-0000-4000-8000-000000000001", J3, 0, PLAN_A, "Garde-corps"),
    decision("10000000-0000-4000-8000-000000000002", J2, 0, PLAN_B, "Regard"),
    decision("10000000-0000-4000-8000-000000000003", J1, 3, PLAN_A, "Porte coupe-feu"),
  ],
  affaire_intake_documents: [PLAN_A, PLAN_B].map((id) => ({ id, tenant_id: T, project_id: P, deleted_at: null, deletion_token: null })),
  takeoff_item_answers: [],
};

function client() {
  return {
    rpc: async () => ({ data: true, error: null }),
    from(table: string) {
      const read: Read = { table, columns: "", filters: [] };
      db.reads.push(read);
      let rows = [...(tables[table] ?? [])];
      let count = false;
      const answer = () => ({ data: rows, error: null, count: count ? rows.length : null });
      const builder = {
        select: (columns: string, options?: { count?: string }) => ((read.columns = columns, count = options?.count === "exact"), builder),
        eq: (column: string, value: unknown) => (read.filters.push(["eq", column, value]),
          (rows = rows.filter((row) => row[column] === value)), builder),
        in: (column: string, values: unknown[]) => (read.filters.push(["in", column, values]),
          (rows = rows.filter((row) => values.includes(row[column]))), builder),
        is: (column: string, value: unknown) => ((rows = rows.filter((row) => row[column] === value)), builder),
        order: () => builder,
        range: async (from: number, to: number) => ({ ...answer(), data: rows.slice(from, to + 1) }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(answer()).then(resolve),
      };
      return builder;
    },
  };
}

beforeEach(() => {
  db.reads = [];
  db.member = client();
  db.service = client();
});

describe("readUnlistedFinds for one reading of one plan", () => {
  it("answers the affaire's ouvrages cut to that reading, and the notices of its plan", async () => {
    const affaire = await readUnlistedFinds(P);
    // The affaire's: J1's page 1 replaced by J3, J1's « Garde-corps » settled on J3, decided finds left out.
    expect(affaire.finds.map((find) => [find.jobId, find.index])).toEqual([[J1, 1], [J2, 1]]);

    const reading = await readUnlistedFinds(P, { jobId: J1.toUpperCase(), planKey: PLAN_A });
    expect(reading.finds).toEqual(affaire.finds.filter((find) => find.jobId === J1 && find.planKey === PLAN_A));
    expect(reading.decisions).toEqual(affaire.decisions.filter((entry) => entry.jobId === J1));
    expect(reading.notices).toEqual(affaire.notices.filter((notice) => notice.planKey === PLAN_A));
    expect(reading.notices).toHaveLength(2);
    expect({ ...reading, finds: [], decisions: [], notices: [] }).toEqual({ ...affaire, finds: [], decisions: [], notices: [] });
  });

  it("reads that plan's readings and decisions only, and the decisions' own columns", async () => {
    await readUnlistedFinds(P, { jobId: J1, planKey: PLAN_A });
    const decisions = db.reads.find((read) => read.table === "takeoff_find_decisions")!;
    expect(decisions.filters).toContainEqual(["eq", "plan_logical_id", PLAN_A]);
    expect(decisions.columns).not.toBe("*");
    const findings = db.reads.find((read) => read.columns.startsWith("job_id,unlisted_findings"))!;
    expect(findings.filters).toContainEqual(["in", "job_id", [J3, J1]]);
  });
});
