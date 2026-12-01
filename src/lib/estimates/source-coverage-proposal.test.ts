import { describe, expect, it } from "vitest";

import { readSourceCoverageProposal } from "@/lib/estimates/source-coverage-proposal";

const TENANT = "7d2f0000-0000-4000-8000-000000000001";
const VERSION = "7d2f0000-0000-4000-8000-000000000002";
const REQUIREMENT = "7d2f0000-0000-4000-8000-000000000003";
const LINE = "7d2f0000-0000-4000-8000-000000000004";
const OTHER_LINE = "7d2f0000-0000-4000-8000-000000000005";
const lineFact = { kind: "line", itemId: LINE, title: "Calorifuge ECS DN 50", unit: "m", quantity: 120, hours: 6, nature: null, productId: null, parentId: null };

type Call = { name: string; args: Record<string, unknown> };
/** The member's client over this estimate's one line: each read is recorded with its filters or arguments. */
function member() {
  const calls: Call[] = [];
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters[column] = value; return query; },
      abortSignal: () => query,
      maybeSingle: async () => {
        calls.push({ name: table, args: filters });
        const found = table === "estimate_items" && filters.id === LINE && filters.version_id === VERSION
          && filters.tenant_id === TENANT && filters.item_type === "line";
        return { data: found ? { id: LINE, title: lineFact.title } : null, error: null };
      },
    };
    return query;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    const data = name === "get_estimate_source_coverage_targets" && args.p_version_id === VERSION && args.p_kind === "line"
      && lineFact.title.includes(String(args.p_search))
      ? { items: [{ id: LINE, title: lineFact.title, kind: "line", fact: lineFact, components: [] }], nextAfterId: null }
      : { items: [], nextAfterId: null };
    return { abortSignal: async () => ({ data, error: null }) };
  };
  return { auth: { tenantId: TENANT, userId: "7d2f0000-0000-4000-8000-000000000006", supabase: { from, rpc } } as never, calls };
}

const requirement = (overrides: Record<string, unknown> = {}) => ({
  id: REQUIREMENT, treatment: "unresolved", archived: false, links: [] as unknown[], ...overrides,
});
const workspace = (overrides: Record<string, unknown> = {}, selected: Record<string, unknown> | null = requirement()) =>
  ({ versionId: VERSION, canWrite: true, selectedRequirement: selected, ...overrides }) as never;
const proposal = { treatment: "priced", targetKind: "line", targetId: LINE };

describe("preselection carried by the requirements page address", () => {
  it("preselects the treatment and proposes the estimate's line, read with the member's rights, without linking it", async () => {
    const { auth, calls } = member();
    expect(await readSourceCoverageProposal(auth, workspace(), proposal)).toEqual({
      requirementId: REQUIREMENT, treatment: "priced", target: { id: LINE, title: lineFact.title, fact: lineFact },
    });
    expect(calls).toEqual([
      { name: "estimate_items", args: { id: LINE, version_id: VERSION, tenant_id: TENANT, item_type: "line" } },
      { name: "get_estimate_source_coverage_targets", args: { p_version_id: VERSION, p_kind: "line", p_search: lineFact.title, p_limit: 100 } },
    ]);
  });

  it.each([
    ["an unknown treatment", { ...proposal, treatment: "chiffre" }],
    ["« Non arbitré », which preselects nothing", { ...proposal, treatment: "unresolved" }],
    ["a repeated treatment", { ...proposal, treatment: ["priced", "excluded"] }],
  ])("ignores %s", async (_case, params) => {
    const { auth, calls } = member();
    expect(await readSourceCoverageProposal(auth, workspace(), params)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("preselects a treatment that needs no line when it comes alone", async () => {
    const { auth, calls } = member();
    expect(await readSourceCoverageProposal(auth, workspace(), { treatment: "excluded" })).toEqual({
      requirementId: REQUIREMENT, treatment: "excluded", target: null,
    });
    expect(calls).toEqual([]);
  });

  it.each([
    ["a line of another estimate", { ...proposal, targetId: OTHER_LINE }],
    ["a malformed line", { ...proposal, targetId: "ligne-1" }],
    ["a target that is not a line", { ...proposal, targetKind: "register" }],
    ["a target kind without its identifier", { treatment: "priced", targetKind: "line" }],
    ["a target identifier without its kind", { treatment: "priced", targetId: LINE }],
    ["« Chiffré » without a line", { treatment: "priced" }],
    ["a line for a treatment without a line", { ...proposal, treatment: "excluded" }],
  ])("ignores the whole address with %s", async (_case, params) => {
    const { auth } = member();
    expect(await readSourceCoverageProposal(auth, workspace(), params)).toBeNull();
  });

  it("ignores the whole address when the requirement already links its line", async () => {
    const { auth, calls } = member();
    const linked = requirement({ links: [{ id: OTHER_LINE, kind: "line", itemId: LINE, justification: "Déjà repris." }] });
    expect(await readSourceCoverageProposal(auth, workspace({}, linked), proposal)).toBeNull();
    expect(calls).toEqual([]);
  });

  it.each([
    ["no requirement opened", workspace({}, null)],
    ["a requirement already arbitrated", workspace({}, requirement({ treatment: "excluded" }))],
    ["an archived requirement", workspace({}, requirement({ archived: true }))],
    ["a review this member may only read", workspace({ canWrite: false })],
  ])("applies nothing to %s", async (_case, value) => {
    const { auth, calls } = member();
    expect(await readSourceCoverageProposal(auth, value, proposal)).toBeNull();
    expect(calls).toEqual([]);
  });
});
