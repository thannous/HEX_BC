import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(),
}));

vi.mock("@/lib/takeoff/feature-flags", () => ({
  assertTakeoffEnabled: vi.fn(),
}));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import {
  compareTakeoffJobs,
  parseCompareTakeoffJobsQuery,
} from "@/lib/takeoff/server";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const JOB_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_JOB_ID = "55555555-5555-4555-8555-555555555555";
const PLAN_SET_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_PLAN_SET_ID = "aaaaaaaa-0000-4000-8000-000000000002";

type StoredJob = {
  id: string;
  tenant_id: string;
  estimate_version_id: string;
  status: string;
  level: string;
  source_file_name: string | null;
  source_file_type: string | null;
  source_file_size_bytes: number | null;
  source_file_path: string | null;
  plan_set_id?: string | null;
  prompt_version: string | null;
  schema_version: string | null;
  model: string | null;
  thinking_level: string | null;
  media_resolution: string | null;
  retry_count: number;
  next_retry_at: string | null;
  last_error_at: string | null;
  token_count: number | null;
  cost_cents: number | null;
  duration_ms: number | null;
  started_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
};

type StoredItem = {
  id: string;
  tenant_id: string;
  job_id: string;
  designation: string;
  quantity: number;
  unit: string;
  confidence: number | null;
  evidence: string | null;
  source_file_name: string | null;
  source_page: number | null;
  metadata: Record<string, unknown>;
  is_excluded: boolean;
  exclusion_reason: string | null;
  is_verified: boolean;
  verified_at: string | null;
  verified_by: string | null;
  created_at: string;
  updated_at: string;
};

function makeJob(overrides: Partial<StoredJob> = {}): StoredJob {
  return {
    id: JOB_ID,
    tenant_id: TENANT_ID,
    estimate_version_id: VERSION_ID,
    status: "completed",
    level: "A",
    source_file_name: "plan-rev-a.pdf",
    source_file_type: "application/pdf",
    source_file_size_bytes: 1024,
    source_file_path: `${TENANT_ID}/${JOB_ID}/plan.pdf`,
    prompt_version: "takeoff-a-v2",
    schema_version: "v1",
    model: "gemini-3-flash-preview",
    thinking_level: "high",
    media_resolution: null,
    retry_count: 0,
    next_retry_at: null,
    last_error_at: null,
    token_count: 120,
    cost_cents: 4,
    duration_ms: 1000,
    started_at: "2026-02-25T10:00:00.000Z",
    completed_at: "2026-02-25T10:00:01.000Z",
    error_code: null,
    error_message: null,
    created_at: "2026-02-25T09:59:00.000Z",
    updated_at: "2026-02-25T10:00:01.000Z",
    created_by: USER_ID,
    ...overrides,
  };
}

function makeItem(overrides: Partial<StoredItem> = {}): StoredItem {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    tenant_id: TENANT_ID,
    job_id: JOB_ID,
    designation: "Cable U1000",
    quantity: 8,
    unit: "ml",
    confidence: 0.82,
    evidence: null,
    source_file_name: "plan-rev-a.pdf",
    source_page: 3,
    metadata: {},
    is_excluded: false,
    exclusion_reason: null,
    is_verified: false,
    verified_at: null,
    verified_by: null,
    created_at: "2026-02-25T10:00:02.000Z",
    updated_at: "2026-02-25T10:00:02.000Z",
    ...overrides,
  };
}

function createSupabaseMock(input?: {
  jobs?: StoredJob[];
  items?: StoredItem[];
}) {
  const jobs = input?.jobs ?? [makeJob(), makeJob({ id: OTHER_JOB_ID })];
  const items =
    input?.items ??
    [
      makeItem({
        id: "77777777-7777-4777-8777-777777777777",
        job_id: JOB_ID,
        designation: "Cable U1000",
        quantity: 8,
      }),
      makeItem({
        id: "88888888-8888-4888-8888-888888888888",
        job_id: OTHER_JOB_ID,
        designation: "Cable U1000",
        quantity: 10,
      }),
      makeItem({
        id: "99999999-9999-4999-8999-999999999999",
        job_id: OTHER_JOB_ID,
        designation: "Tube PVC",
        quantity: 2,
      }),
    ];

  const state = {
    jobs,
    items,
  };

  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "takeoff_jobs") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              maybeSingle: vi.fn(async () => {
                const row =
                  state.jobs.find(
                    (job) =>
                      (!filters.tenant_id || job.tenant_id === filters.tenant_id) &&
                      (!filters.id || job.id === filters.id)
                  ) ?? null;

                return { data: row, error: null };
              }),
            };

            return builder;
          }),
        };
      }

      if (table === "takeoff_items") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            let rangeStart = 0;
            let rangeEnd = 0;

            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              order: vi.fn(() => builder),
              range: vi.fn(async (start: number, end: number) => {
                rangeStart = start;
                rangeEnd = end;

                const rows = state.items.filter(
                  (item) =>
                    (!filters.tenant_id || item.tenant_id === filters.tenant_id) &&
                    (!filters.job_id || item.job_id === filters.job_id)
                );

                return {
                  data: rows.slice(rangeStart, rangeEnd + 1),
                  count: rows.length,
                  error: null,
                };
              }),
            };

            return builder;
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
  };

  return supabase;
}

describe("compareTakeoffJobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
  });

  // M1b : un même document se reconnaît à sa référence durable, jamais au nom nettoyé pour Storage
  // (« Plan R+1.pdf » et « Plan R-1.pdf » y deviennent tous deux « Plan-R-1.pdf »).
  it.each([
    {
      name: "R+1 and R-1 plan sets sharing the sanitized name Plan-R-1.pdf are not paired",
      base: { plan_set_id: PLAN_SET_ID, source_file_name: "Plan-R-1.pdf" },
      other: { plan_set_id: OTHER_PLAN_SET_ID, source_file_name: "Plan-R-1.pdf" },
      paired: false,
    },
    {
      name: "an uploaded file and a plan set with the same label are not paired",
      base: { plan_set_id: null, source_file_name: "Plan R+1.pdf" },
      other: { plan_set_id: PLAN_SET_ID, source_file_name: "Plan R+1.pdf" },
      paired: false,
    },
    {
      name: "two runs of the same plan set are paired whatever their first file label",
      base: { plan_set_id: PLAN_SET_ID, source_file_name: "Plan R+1.pdf" },
      other: { plan_set_id: PLAN_SET_ID, source_file_name: "Plan R+1 indice B.pdf" },
      paired: true,
    },
    {
      name: "two uploads are paired by their original label, NFC and case aside",
      base: { plan_set_id: null, source_file_name: "Électricité R+1.pdf" },
      other: { plan_set_id: null, source_file_name: "ÉLECTRICITÉ R+1.pdf".normalize("NFD") },
      paired: true,
    },
  ])("pairs jobs by document reference: $name", async ({ base, other, paired }) => {
    const supabase = createSupabaseMock({
      jobs: [makeJob({ id: JOB_ID, ...base }), makeJob({ id: OTHER_JOB_ID, ...other })],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const comparison = compareTakeoffJobs(JOB_ID, parseCompareTakeoffJobsQuery({ with: OTHER_JOB_ID }));

    if (paired) {
      await expect(comparison).resolves.toMatchObject({ base_job_id: JOB_ID, other_job_id: OTHER_JOB_ID });
    } else {
      await expect(comparison).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    }
  });
});
