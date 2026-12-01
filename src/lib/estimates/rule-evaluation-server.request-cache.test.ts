import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));

import { loadEstimateRulesWithApprovals } from "@/lib/estimates/rule-evaluation-server";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import { runInRequestScope } from "@/test/react-request-cache";

// The approval summary and the send gating of the affaire page both evaluate the rules of one version.

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_TENANT_ID = "23232323-2323-4232-8232-232323232323";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_VERSION_ID = "34343434-3434-4343-8343-343434343434";
const RULE_ID = "99999999-9999-4999-8999-999999999999";
const OTHER_RULE_ID = "98989898-9898-4989-8989-989898989898";

function rule(id: string, tenantId: string) {
  return {
    id, created_at: "2026-03-01T09:00:00.000Z", updated_at: "2026-03-01T09:00:00.000Z", tenant_id: tenantId,
    rule_type: "require_approval", scope_type: "global", scope_id: null, threshold_value: 100000,
    action: "require_approval", is_active: true,
  };
}

function approval(id: string, versionId: string, ruleId: string, tenantId = TENANT_ID) {
  return {
    id, created_at: "2026-03-02T09:00:00.000Z", updated_at: "2026-03-02T09:00:00.000Z", tenant_id: tenantId,
    version_id: versionId, rule_id: ruleId, requested_by: null, approved_by: null, status: "approved",
    decided_at: "2026-03-02T09:00:00.000Z", approved_content_revision: 1, review_cycle_id: null, superseded_at: null,
  };
}

function rulesApi() {
  return createInMemoryRestApi({
    estimate_rules: [rule(RULE_ID, TENANT_ID), rule(OTHER_RULE_ID, OTHER_TENANT_ID)],
    estimate_approvals: [
      approval("a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1", VERSION_ID, RULE_ID),
      approval("a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2", OTHER_VERSION_ID, RULE_ID),
      approval("a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3", OTHER_VERSION_ID, OTHER_RULE_ID, OTHER_TENANT_ID),
    ],
  });
}

describe("loadEstimateRulesWithApprovals in one server request", () => {
  it("reads the rules and approvals of a version once for the approval summary and the send gating", async () => {
    const { client, requests } = rulesApi();
    const input = { supabase: client as never, tenantId: TENANT_ID, versionId: VERSION_ID };
    const alone = await loadEstimateRulesWithApprovals(input);
    requests.length = 0;

    const [approvalSide, gatingSide] = await runInRequestScope(() => Promise.all([
      loadEstimateRulesWithApprovals({ ...input }),
      loadEstimateRulesWithApprovals({ ...input }),
    ]));

    expect(requests.map((request) => request.table)).toEqual(["estimate_rules", "estimate_approvals"]);
    expect(approvalSide).toEqual(alone);
    expect(gatingSide).toEqual(alone);
    expect(alone.approvals.map((row) => row.version_id)).toEqual([VERSION_ID]);
  });

  it("shares no rules between versions, tenants or with a background client", async () => {
    const { client, requests } = rulesApi();
    const supabase = client as never;

    const [first, otherVersion, otherTenant] = await runInRequestScope(() => Promise.all([
      loadEstimateRulesWithApprovals({ supabase, tenantId: TENANT_ID, versionId: VERSION_ID }),
      loadEstimateRulesWithApprovals({ supabase, tenantId: TENANT_ID, versionId: OTHER_VERSION_ID }),
      loadEstimateRulesWithApprovals({ supabase, tenantId: OTHER_TENANT_ID, versionId: OTHER_VERSION_ID }),
    ]));
    expect(requests.filter((request) => request.table === "estimate_rules")).toHaveLength(3);
    expect(first.approvals.map((row) => row.id)).toEqual(["a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1"]);
    expect(otherVersion.approvals.map((row) => row.id)).toEqual(["a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2"]);
    expect(otherTenant.rules.map((row) => row.id)).toEqual([OTHER_RULE_ID]);
    expect(otherTenant.approvals.map((row) => row.id)).toEqual(["a3a3a3a3-a3a3-4a3a-8a3a-a3a3a3a3a3a3"]);

    requests.length = 0;
    await runInRequestScope(() => withSupabaseReadClient(supabase, () => Promise.all([
      loadEstimateRulesWithApprovals({ supabase, tenantId: TENANT_ID, versionId: VERSION_ID }),
      loadEstimateRulesWithApprovals({ supabase, tenantId: TENANT_ID, versionId: VERSION_ID }),
    ])));
    expect(requests.filter((request) => request.table === "estimate_rules")).toHaveLength(2);
  });
});

describe("rules and approvals of two clients in one server request", () => {
  it("never answers a member client with what a service-role client read, nor the reverse", async () => {
    const member = rulesApi();
    const service = createInMemoryRestApi({
      estimate_rules: [rule(RULE_ID, TENANT_ID), rule("97979797-9797-4979-8979-979797979797", TENANT_ID)],
      estimate_approvals: [],
    });
    const scope = { tenantId: TENANT_ID, versionId: VERSION_ID };

    const [asMember, asService] = await runInRequestScope(() => Promise.all([
      loadEstimateRulesWithApprovals({ supabase: member.client as never, ...scope }),
      loadEstimateRulesWithApprovals({ supabase: service.client as never, ...scope }),
    ]));

    expect(asMember.rules.map((row) => row.id)).toEqual([RULE_ID]);
    expect(asService.rules).toHaveLength(2);
    expect(member.requests.length).toBeGreaterThan(0);
    expect(service.requests.length).toBeGreaterThan(0);
  });
});
