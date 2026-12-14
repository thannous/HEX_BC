import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(),
}));

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { requestAffaireRegisterRevalidation } from "@/lib/affaires/register-edits-server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";
const TRIGGER_DOCUMENT_ID = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-03-13T10:00:00.000Z";

function createProjectRow() {
  return {
    id: PROJECT_ID,
    tenant_id: TENANT_ID,
    user_id: USER_ID,
    name: "Affaire test",
    reference: "AFF-TEST",
    client_name: "Client test",
    is_archived: false,
  };
}

function createValidatedEntryRow() {
  return {
    id: ENTRY_ID,
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    version_id: null,
    source_document_id: null,
    kind: "missing_piece" as const,
    code: "missing_dpgf",
    text: "DPGF manquant",
    severity: "critical" as const,
    status: "validated" as const,
    origin_kind: "system" as const,
    scope_type: "project" as const,
    scope_id: null,
    scope_ref: null,
    scope_label: "Affaire test",
    source_file_name: "dpgf.pdf",
    sync_key: "missing_piece:missing_dpgf",
    is_active: true,
    metadata: {},
    created_by: USER_ID,
    updated_by: USER_ID,
    created_at: NOW,
    updated_at: NOW,
    created_by_profile: null,
    updated_by_profile: null,
  };
}

function createRevalidatedEntryRow() {
  return {
    ...createValidatedEntryRow(),
    status: "open" as const,
    metadata: {
      revalidationRequest: {
        status: "required",
        requestedAt: NOW,
        requestedByUserId: USER_ID,
        previousStatus: "validated",
        cause: "addendum_received",
        triggerDocumentId: TRIGGER_DOCUMENT_ID,
        triggerFileName: "additif-lot-c.pdf",
        impactedStages: ["document_review", "submission_readiness"],
        comment: "Verifier le lot C apres additif.",
      },
    },
  };
}

function createOpenEntryRow() {
  return {
    ...createValidatedEntryRow(),
    status: "open" as const,
  };
}

function createSupabaseMock(
  entryFactory:
    | typeof createValidatedEntryRow
    | typeof createOpenEntryRow = createValidatedEntryRow
) {
  const eventPayloads: unknown[] = [];
  const updatePayloads: unknown[] = [];
  let registerEntriesCall = 0;

  const supabase = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: USER_ID } },
      })),
    },
    rpc: vi.fn(async (name: string, params: Record<string, unknown>) => {
      if (name === "read_role_policy") return { data: null, error: null };
      updatePayloads.push({
        ...(params.p_patch as Record<string, unknown>),
        updated_by: params.p_actor_user_id,
      });
      eventPayloads.push({
        entry_id: params.p_entry_id,
        actor_user_id: params.p_actor_user_id,
        event_type: params.p_event_type,
        reason: params.p_reason,
        before_payload: params.p_before_payload,
        after_payload: params.p_after_payload,
      });
      return { data: createRevalidatedEntryRow(), error: null };
    }),
    from: vi.fn((table: string) => {
      if (table === "tenant_memberships") {
        const builder = {
          select: vi.fn(),
          eq: vi.fn(),
          order: vi.fn(),
          limit: vi.fn(),
          then: undefined as ((onfulfilled?: (value: unknown) => unknown) => Promise<unknown>) | undefined,
        };
        builder.select.mockReturnValue(builder);
        builder.eq.mockReturnValue(builder);
        builder.order.mockReturnValue(builder);
        builder.limit.mockReturnValue(builder);
        builder.then = (onfulfilled) =>
          Promise.resolve({
            data: [
              {
                tenant_id: TENANT_ID,
                role: "admin",
                is_default: true,
                created_at: NOW,
              },
            ],
            error: null,
          }).then(onfulfilled);
        return builder;
      }

      if (table === "estimate_projects") {
        const builder = {
          select: vi.fn(),
          eq: vi.fn(),
          maybeSingle: vi.fn(async () => ({
            data: createProjectRow(),
            error: null,
          })),
        };
        builder.select.mockReturnValue(builder);
        builder.eq.mockReturnValue(builder);
        return builder;
      }

      if (table === "affaire_register_events") {
        return {
          insert: vi.fn(async (payload: unknown) => {
            eventPayloads.push(payload);
            return { error: null };
          }),
        };
      }

      if (table === "affaire_register_entries") {
        const currentCall = registerEntriesCall++;
        const builder = {
          select: vi.fn(),
          eq: vi.fn(),
          maybeSingle: vi.fn(),
          update: vi.fn(),
          single: vi.fn(),
        };
        builder.select.mockReturnValue(builder);
        builder.eq.mockReturnValue(builder);
        builder.maybeSingle.mockImplementation(async () => {
          if (currentCall !== 0) {
            throw new Error(`Unexpected maybeSingle call #${currentCall}`);
          }
          return {
            data: entryFactory(),
            error: null,
          };
        });
        builder.update.mockImplementation((payload: unknown) => {
          updatePayloads.push(payload);
          return builder;
        });
        builder.single.mockImplementation(async () => {
          if (currentCall !== 1) {
            throw new Error(`Unexpected single call #${currentCall}`);
          }
          return {
            data: createRevalidatedEntryRow(),
            error: null,
          };
        });
        return builder;
      }

      throw new Error(`Unexpected table ${table}`);
    }),
  };

  vi.mocked(createServiceRoleClient).mockReturnValue(supabase as never);
  return { supabase, eventPayloads, updatePayloads };
}

describe("requestAffaireRegisterRevalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects revalidation requests for unresolved entries", async () => {
    const { supabase, eventPayloads, updatePayloads } = createSupabaseMock(
      createOpenEntryRow
    );
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      requestAffaireRegisterRevalidation({
        projectId: PROJECT_ID,
        entryId: ENTRY_ID,
        cause: "manual_reopen",
        impactedStages: ["document_review"],
      })
    ).rejects.toThrow(
      "Seules les entrées déjà résolues peuvent être relancées en revalidation."
    );

    expect(updatePayloads).toHaveLength(0);
    expect(eventPayloads).toHaveLength(0);
  });
});
