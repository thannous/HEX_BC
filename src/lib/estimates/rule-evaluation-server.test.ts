import { describe, expect, it, vi } from "vitest";

// Pagination faults are covered with the real SDK in read-all.test.ts.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));

import { evaluateRules } from "@/lib/estimates/rule-evaluation-server";
import { checkApprovalRule } from "@/lib/estimates/rule-evaluation";

describe("approval threshold", () => {
  it("requires approval as soon as the HT reaches the configured threshold", () => {
    expect(
      checkApprovalRule({ actualValue: 500_000, threshold: 500_000 }),
    ).toMatchObject({ violated: true });
    expect(
      checkApprovalRule({ actualValue: 499_999, threshold: 500_000 }),
    ).toMatchObject({ violated: false });
  });
});

type QueryResult = {
  data: unknown;
  error: { code: string; message: string } | null;
};

function createRulesEngineSupabaseMock(input: {
  rules: unknown[];
  approvals?: unknown[];
  contentRevision?: number;
  takeoffJobs?: unknown[];
  takeoffVersionLinks?: unknown[];
  takeoffDpgfLinks?: unknown[];
  takeoffItems?: unknown[];
}) {
  const rulesBuilder = {
    eq: () => rulesBuilder,
    order: () =>
      Promise.resolve({
        data: input.rules,
        error: null,
      } satisfies QueryResult),
  };

  const approvalsBuilder = {
    eq: () => approvalsBuilder,
    in: () => approvalsBuilder,
    is: () => approvalsBuilder,
    order: () =>
      Promise.resolve({
        data: input.approvals ?? [],
        error: null,
      } satisfies QueryResult),
  };

  const takeoffJobsBuilder = {
    data: input.takeoffJobs ?? [],
    error: null,
    eq: () => takeoffJobsBuilder,
  };

  const takeoffVersionLinksBuilder = {
    data: input.takeoffVersionLinks ?? [],
    error: null,
    eq: () => takeoffVersionLinksBuilder,
  };

  const takeoffDpgfLinksBuilder = {
    data: input.takeoffDpgfLinks ?? [],
    error: null,
    eq: () => takeoffDpgfLinksBuilder,
    in: () => takeoffDpgfLinksBuilder,
  };

  const takeoffItemsBuilder = {
    data: input.takeoffItems ?? [],
    error: null,
    eq: () => takeoffItemsBuilder,
    in: () => takeoffItemsBuilder,
  };

  return {
    rpc: (functionName: string) => {
      if (functionName !== "get_estimate_content_revision") {
        throw new Error(`Unexpected RPC: ${functionName}`);
      }

      return Promise.resolve({
        data: input.contentRevision ?? 1,
        error: null,
      });
    },
    from: (table: string) => {
      if (table === "estimate_rules") {
        return {
          select: () => rulesBuilder,
        };
      }

      if (table === "estimate_approvals") {
        return {
          select: () => approvalsBuilder,
        };
      }

      if (table === "takeoff_jobs") {
        return {
          select: () => takeoffJobsBuilder,
        };
      }

      if (table === "takeoff_version_links") {
        return {
          select: () => takeoffVersionLinksBuilder,
        };
      }

      if (table === "takeoff_dpgf_links") {
        return {
          select: () => takeoffDpgfLinksBuilder,
        };
      }

      if (table === "takeoff_items") {
        return {
          select: () => takeoffItemsBuilder,
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

describe("rules engine", () => {
  it("raises a blocking violation when min_margin is not met", async () => {
    const supabase = createRulesEngineSupabaseMock({
      rules: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "min_margin",
          scope_type: "global",
          scope_id: null,
          threshold_value: 1500,
          action: "block",
          is_active: true,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 900,
        margin_multiplier: 1,
        discount_bp: 0,
        total_ht_cents: 100000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.blockingViolations).toHaveLength(1);
    expect(result.warningViolations).toHaveLength(0);
    expect(result.blockingViolations[0]).toEqual(
      expect.objectContaining({
        rule_type: "min_margin",
        severity: "blocking",
        metric_key: "margin_bp",
        comparator: ">=",
      })
    );
  });

  it("uses the historical multiplier when the stored margin is missing", async () => {
    const supabase = createRulesEngineSupabaseMock({
      rules: [
        {
          id: "12121212-1212-4212-8212-121212121212",
          created_at: "2026-08-12T08:00:00.000Z",
          updated_at: "2026-08-12T08:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "min_margin",
          scope_type: "global",
          scope_id: null,
          threshold_value: 1000,
          action: "block",
          is_active: true,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: null,
        margin_multiplier: 1.25,
        calc_engine_version: 1,
        discount_bp: 0,
        total_ht_cents: 100000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.violations).toHaveLength(0);
  });

  it.each([
    ["higher cost", 71_430, true],
    ["lower cost", 62_500, false],
  ] as const)(
    "evaluates min_margin from the current snapshot at %s",
    async (_label, costSubtotal, shouldViolate) => {
      const supabase = createRulesEngineSupabaseMock({
        rules: [
          {
            id: "13131313-1313-4313-8313-131313131313",
            created_at: "2026-08-12T08:00:00.000Z",
            updated_at: "2026-08-12T08:00:00.000Z",
            tenant_id: "22222222-2222-4222-8222-222222222222",
            rule_type: "min_margin",
            scope_type: "global",
            scope_id: null,
            threshold_value: 3_000,
            action: "block",
            is_active: true,
          },
        ],
      });

      const result = await evaluateRules({
        supabase: supabase as never,
        tenantId: "22222222-2222-4222-8222-222222222222",
        version: {
          id: "33333333-3333-4333-8333-333333333333",
          project_id: "44444444-4444-4444-8444-444444444444",
          margin_bp: 0,
          calc_engine_version: 3,
          content_revision: 4,
          calc_snapshot_content_revision: 4,
          calc_snapshot_context: {
            engine: 3, cost_subtotal_cents: costSubtotal,
          },
          discount_bp: 0,
          total_ht_cents: 100_000,
        },
        project: {
          id: "44444444-4444-4444-8444-444444444444",
          client_name: "Client A",
        },
        items: [],
      });

      expect(result.blockingViolations.length > 0).toBe(shouldViolate);
    }
  );

  it("raises a warning violation for max_discount with warn action", async () => {
    const supabase = createRulesEngineSupabaseMock({
      rules: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "max_discount",
          scope_type: "global",
          scope_id: null,
          threshold_value: 500,
          action: "warn",
          is_active: true,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1200,
        margin_multiplier: 1,
        discount_bp: 1200,
        total_ht_cents: 100000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.blockingViolations).toHaveLength(0);
    expect(result.warningViolations).toHaveLength(1);
    expect(result.warningViolations[0]).toEqual(
      expect.objectContaining({
        rule_type: "max_discount",
        severity: "warning",
        metric_key: "discount_bp",
        comparator: "<=",
      })
    );
  });

  it("fails closed when an approval belongs to an older content revision", async () => {
    const ruleId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const supabase = createRulesEngineSupabaseMock({
      contentRevision: 2,
      rules: [
        {
          id: ruleId,
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "require_approval",
          scope_type: "global",
          scope_id: null,
          threshold_value: 100000,
          action: "require_approval",
          is_active: true,
        },
      ],
      approvals: [
        {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          created_at: "2026-02-23T10:00:00.000Z",
          updated_at: "2026-02-23T10:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          version_id: "33333333-3333-4333-8333-333333333333",
          rule_id: ruleId,
          requested_by: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          approved_by: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          status: "approved",
          decided_at: "2026-02-23T10:30:00.000Z",
          approved_content_revision: 1,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1200,
        margin_multiplier: 1,
        discount_bp: 200,
        total_ht_cents: 150000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.blockingViolations).toEqual([
      expect.objectContaining({
        rule_id: ruleId,
        approval_status: "missing",
      }),
    ]);
  });

  it("marks an approved approval stale in summary projection", async () => {
    const ruleId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const supabase = createRulesEngineSupabaseMock({
      contentRevision: 2,
      rules: [
        {
          id: ruleId,
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "require_approval",
          scope_type: "global",
          scope_id: null,
          threshold_value: 100000,
          action: "require_approval",
          is_active: true,
        },
      ],
      approvals: [
        {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          created_at: "2026-02-23T10:00:00.000Z",
          updated_at: "2026-02-23T10:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          version_id: "33333333-3333-4333-8333-333333333333",
          rule_id: ruleId,
          requested_by: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          approved_by: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          status: "approved",
          decided_at: "2026-02-23T10:30:00.000Z",
          approved_content_revision: 1,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1200,
        margin_multiplier: 1,
        discount_bp: 200,
        total_ht_cents: 150000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
      preserveApprovedRequiresApproval: true,
    });

    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toEqual(
      expect.objectContaining({
        approval_status: "missing",
        rule_type: "require_approval",
      })
    );
  });

  it("surfaces unavailable approval signals when canonical data is missing", async () => {
    const supabase = createRulesEngineSupabaseMock({
      rules: [
        {
          id: "99999999-9999-4999-8999-999999999999",
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "critical_exceptions_max",
          scope_type: "global",
          scope_id: null,
          threshold_value: 0,
          action: "require_approval",
          is_active: true,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1500,
        margin_multiplier: 1,
        discount_bp: 100,
        total_ht_cents: 90000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.violations).toHaveLength(0);
    expect(result.unavailableSignals).toEqual([
      expect.objectContaining({
        metric_key: "critical_exceptions_count",
        source_state: "unavailable",
      }),
    ]);
  });

  it("accepts a fresh director approval for an unavailable require-approval signal", async () => {
    const ruleId = "99999999-9999-4999-8999-999999999999";
    const supabase = createRulesEngineSupabaseMock({
      contentRevision: 7,
      rules: [
        {
          id: ruleId,
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "critical_exceptions_max",
          scope_type: "global",
          scope_id: null,
          threshold_value: 0,
          action: "require_approval",
          is_active: true,
        },
      ],
      approvals: [
        {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          created_at: "2026-02-23T10:00:00.000Z",
          updated_at: "2026-02-23T10:30:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          version_id: "33333333-3333-4333-8333-333333333333",
          rule_id: ruleId,
          requested_by: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          approved_by: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          status: "approved",
          decided_at: "2026-02-23T10:30:00.000Z",
          approved_content_revision: 7,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1500,
        margin_multiplier: 1,
        discount_bp: 100,
        total_ht_cents: 90000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.violations).toHaveLength(0);
    expect(result.unavailableSignals).toHaveLength(0);
  });

  it.each([
    ["stale", "approved", 6],
    ["unversioned", "approved", null],
    ["rejected", "rejected", 7],
  ] as const)(
    "keeps an unavailable require-approval signal blocking for a %s approval",
    async (_case, status, approvedContentRevision) => {
      const ruleId = "99999999-9999-4999-8999-999999999999";
      const supabase = createRulesEngineSupabaseMock({
        contentRevision: 7,
        rules: [
          {
            id: ruleId,
            created_at: "2026-02-23T09:00:00.000Z",
            updated_at: "2026-02-23T09:00:00.000Z",
            tenant_id: "22222222-2222-4222-8222-222222222222",
            rule_type: "missing_line_evidence_max",
            scope_type: "global",
            scope_id: null,
            threshold_value: 0,
            action: "require_approval",
            is_active: true,
          },
        ],
        approvals: [
          {
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            created_at: "2026-02-23T10:00:00.000Z",
            updated_at: "2026-02-23T10:30:00.000Z",
            tenant_id: "22222222-2222-4222-8222-222222222222",
            version_id: "33333333-3333-4333-8333-333333333333",
            rule_id: ruleId,
            requested_by: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            approved_by:
              status === "approved"
                ? "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
                : "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            status,
            decided_at: "2026-02-23T10:30:00.000Z",
            approved_content_revision: approvedContentRevision,
          },
        ],
      });

      const result = await evaluateRules({
        supabase: supabase as never,
        tenantId: "22222222-2222-4222-8222-222222222222",
        version: {
          id: "33333333-3333-4333-8333-333333333333",
          project_id: "44444444-4444-4444-8444-444444444444",
          margin_bp: 1500,
          margin_multiplier: 1,
          discount_bp: 100,
          total_ht_cents: 90000,
        },
        project: {
          id: "44444444-4444-4444-8444-444444444444",
          client_name: "Client A",
        },
        items: [],
      });

      expect(result.violations).toHaveLength(0);
      expect(result.unavailableSignals).toEqual([
        expect.objectContaining({
          rule_id: ruleId,
          action: "require_approval",
          source_state: "unavailable",
        }),
      ]);
    }
  );

  it("keeps an unavailable block action fail-closed despite a fresh approval row", async () => {
    const ruleId = "99999999-9999-4999-8999-999999999999";
    const supabase = createRulesEngineSupabaseMock({
      contentRevision: 7,
      rules: [
        {
          id: ruleId,
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "critical_exceptions_max",
          scope_type: "global",
          scope_id: null,
          threshold_value: 0,
          action: "block",
          is_active: true,
        },
      ],
      approvals: [
        {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          created_at: "2026-02-23T10:00:00.000Z",
          updated_at: "2026-02-23T10:30:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          version_id: "33333333-3333-4333-8333-333333333333",
          rule_id: ruleId,
          requested_by: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          approved_by: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          status: "approved",
          decided_at: "2026-02-23T10:30:00.000Z",
          approved_content_revision: 7,
        },
      ],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1500,
        margin_multiplier: 1,
        discount_bp: 100,
        total_ht_cents: 90000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [],
    });

    expect(result.unavailableSignals).toEqual([
      expect.objectContaining({
        rule_id: ruleId,
        action: "block",
        source_state: "unavailable",
      }),
    ]);
  });

  it("treats missing DPGF links as zero coverage when takeoff jobs exist", async () => {
    const ruleId = "d0d0d0d0-1111-4111-8111-111111111111";
    const supabase = createRulesEngineSupabaseMock({
      rules: [
        {
          id: ruleId,
          created_at: "2026-02-23T09:00:00.000Z",
          updated_at: "2026-02-23T09:00:00.000Z",
          tenant_id: "22222222-2222-4222-8222-222222222222",
          rule_type: "dpgf_coverage_min",
          scope_type: "global",
          scope_id: null,
          threshold_value: 7500,
          action: "require_approval",
          is_active: true,
        },
      ],
      takeoffJobs: [{ id: "job-1" }],
      takeoffVersionLinks: [],
      takeoffDpgfLinks: [],
    });

    const result = await evaluateRules({
      supabase: supabase as never,
      tenantId: "22222222-2222-4222-8222-222222222222",
      version: {
        id: "33333333-3333-4333-8333-333333333333",
        project_id: "44444444-4444-4444-8444-444444444444",
        margin_bp: 1500,
        margin_multiplier: 1,
        discount_bp: 100,
        total_ht_cents: 90000,
      },
      project: {
        id: "44444444-4444-4444-8444-444444444444",
        client_name: "Client A",
      },
      items: [
        {
          id: "line-1",
          category_id: null,
          item_type: "line",
        },
        {
          id: "line-2",
          category_id: null,
          item_type: "line",
        },
      ],
    });

    expect(result.unavailableSignals).toHaveLength(0);
    expect(result.violations).toEqual([
      expect.objectContaining({
        rule_id: ruleId,
        metric_key: "dpgf_coverage_bp",
        actual_value: 0,
        approval_status: "missing",
      }),
    ]);
  });
});
