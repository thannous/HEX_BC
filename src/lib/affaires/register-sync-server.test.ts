import { describe, expect, it, vi } from "vitest";

// The HTTP pagination contract is exercised with the real SDK in read-all.test.ts.
// These retained domain tests supply complete query results at the reader boundary.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(),
}));

import { syncAffaireRegisterMissingPieces } from "@/lib/affaires/register-sync-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";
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

function createInactiveExistingRow() {
  return {
    id: ENTRY_ID,
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    version_id: null,
    source_document_id: null,
    kind: "missing_piece" as const,
    code: "missing_plans",
    text: "Plans manquants",
    severity: "critical" as const,
    status: "validated" as const,
    origin_kind: "system" as const,
    scope_type: "project" as const,
    scope_id: null,
    scope_ref: null,
    scope_label: "Affaire test",
    source_file_name: "plans.pdf",
    sync_key: "missing_piece:missing_plans",
    is_active: false,
    metadata: {
      clientClarificationRequest: {
        status: "clarify_with_client",
        requestedAt: NOW,
        requestedByUserId: USER_ID,
        previousStatus: "open",
        comment: "Ancienne clarification",
      },
      continuationDecision: {
        status: "accepted_with_hypothesis",
        hypothesisEntryId: "55555555-5555-4555-8555-555555555555",
        hypothesisText: "Ancienne hypothese",
        acceptedAt: NOW,
        acceptedByUserId: USER_ID,
        comment: "Ancienne continuation",
      },
      continuationSource: {
        entryId: ENTRY_ID,
      },
      revalidationRequest: {
        status: "required",
        requestedAt: NOW,
        requestedByUserId: USER_ID,
        previousStatus: "validated",
        cause: "addendum_received",
        triggerDocumentId: null,
        triggerFileName: null,
        impactedStages: ["submission_readiness"],
        comment: "Ancienne revalidation",
      },
      custom: "kept",
    } satisfies Record<string, unknown>,
    created_by: USER_ID,
    updated_by: USER_ID,
    created_at: NOW,
    updated_at: NOW,
  };
}

describe("syncAffaireRegisterMissingPieces", () => {
  it("keeps explicitly dismissed gaps and rechecks only the removed source of a pair", async () => {
    const decided = {decidedAt:NOW,decidedBy:USER_ID,comment:null,files:{},choices:[{reason:"absent"}]};
    const dismissed = { ...createInactiveExistingRow(), code:"missing_cctp",sync_key:"missing_piece:missing_cctp",
      is_active:true, status:"rejected",metadata:{documentDecision:decided} };
    const combined = {...dismissed,id:"55555555-5555-4555-8555-555555555555",code:"missing_bpu_dqe",
      sync_key:"missing_piece:missing_bpu_dqe",metadata:{documentDecision:{...decided,files:{[USER_ID]:"Tableau.xlsx"},
        choices:[{reason:"not_supplied"},{reason:"found",documentId:USER_ID}]}}};
    const rpc = vi.fn(async (name:string, params: Record<string,unknown>)=>({
      data:name==="reconcile_affaire_plan_gap"?false:{...combined,...(params.p_patch as object)},error:null,
    }));
    const builder = {
      select:()=>builder, eq:()=>builder, is:()=>builder, in:async()=>({data:[],error:null}),
      then:(resolve:(value:unknown)=>unknown)=>Promise.resolve(resolve({data:[dismissed,combined],error:null})),
    };
    const supabase = {from:()=>builder,rpc};
    vi.mocked(createServiceRoleClient).mockReturnValue(supabase as never);
    await syncAffaireRegisterMissingPieces({supabase:supabase as never,project:createProjectRow(),missingPieces:[],actorUserId:USER_ID});
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("update_affaire_register_entry_with_event",expect.objectContaining({
      p_entry_id:combined.id,p_patch:expect.objectContaining({status:"open",metadata:expect.objectContaining({
        documentDecision:expect.objectContaining({choices:[{reason:"not_supplied"},{reason:"pending"}],files:{}}),
      })}),
    }));
  });

  it("retires the automatic gap but preserves a human revalidation after the piece arrives", async () => {
    const review = { ...createInactiveExistingRow(), id: USER_ID, code: "missing_dpgf", sync_key: "missing_piece:missing_dpgf", status: "open", is_active: true };
    const stale = { ...review, id: ENTRY_ID, code: "missing_cctp", sync_key: "missing_piece:missing_cctp", metadata: {} };
    const unrelated = { ...stale, id: "55555555-5555-4555-8555-555555555555", sync_key: "manual:keep" };
    const rpc = vi.fn(async (name: string, params: Record<string, unknown>) => ({
      data: name === "reconcile_affaire_plan_gap" ? false : { ...stale, ...(params.p_patch as object) }, error: null,
    }));
    const builder = {
      select: () => builder,
      eq: () => builder,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: [stale, review, unrelated], error: null })),
    };
    const supabase = { from: () => builder, rpc };
    vi.mocked(createServiceRoleClient).mockReturnValue(supabase as never);

    await syncAffaireRegisterMissingPieces({ supabase: supabase as never, project: createProjectRow(), missingPieces: [], actorUserId: USER_ID });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("update_affaire_register_entry_with_event", expect.objectContaining({
      p_entry_id: ENTRY_ID, p_event_type: "deactivated", p_patch: { status: "validated", is_active: false },
    }));
  });

  it("updates the historical default while preserving a manual critical override", async () => {
    const existing = { ...createInactiveExistingRow(), code: "missing_dpgf", text: "DPGF manquant",
      sync_key: "missing_piece:missing_dpgf", status: "open", is_active: true, source_file_name: null,
      metadata: { severityDecision: { mode: "manual", canonicalSeverity: "critical", overriddenSeverity: "critical",
        updatedAt: NOW, updatedByUserId: USER_ID, comment: "Exigence explicite" } } };
    const rpc = vi.fn(async (name: string, params: Record<string, unknown>) => ({
      data: name === "reconcile_affaire_plan_gap" ? false : { ...existing, ...(params.p_patch as object) }, error: null,
    }));
    const builder = {
      select: () => builder, eq: () => builder, in: () => builder,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: [existing], error: null })),
    };
    const supabase = { from: () => builder, rpc };
    vi.mocked(createServiceRoleClient).mockReturnValue(supabase as never);
    await syncAffaireRegisterMissingPieces({ supabase: supabase as never, project: createProjectRow(),
      missingPieces: [{ code: "missing_dpgf", label: "DPGF manquant", severity: "critical" }], actorUserId: USER_ID });
    expect(rpc).toHaveBeenCalledWith("update_affaire_register_entry_with_event", expect.objectContaining({
      p_entry_id: ENTRY_ID, p_patch: expect.objectContaining({ severity: "critical", metadata: expect.objectContaining({
        severityDecision: expect.objectContaining({ mode: "manual", canonicalSeverity: "warning", overriddenSeverity: "critical" }),
      }) }),
    }));
  });

  it("reactivates an optional missing piece without stale workflow or a legacy critical default", async () => {
    const eventPayloads: unknown[] = [];
    const upsertPayloads: Array<Record<string, unknown>> = [];
    const existingRow = { ...createInactiveExistingRow(), code: "missing_cctp", sync_key: "missing_piece:missing_cctp" };
    let registerEntriesCall = 0;

    const supabase = {
      rpc: async (_name: string, params: Record<string, unknown>) => {
        if (_name === "reconcile_affaire_plan_gap") return { data: false, error: null };
        const patch = params.p_patch as Record<string, unknown>;
        upsertPayloads.push({
          project_id: existingRow.project_id,
          ...patch,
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
        return {
          data: {
            ...existingRow,
            ...patch,
            updated_by: USER_ID,
          },
          error: null,
        };
      },
      from: (table: string) => {
        if (table === "affaire_register_events") {
          return {
            insert: async (payload: unknown) => {
              eventPayloads.push(payload);
              return { error: null };
            },
          };
        }

        if (table === "affaire_register_entries") {
          const currentCall = registerEntriesCall++;
          const builder = {
            select: () => builder,
            eq: () => builder,
            in: () =>
              Promise.resolve({
                data: currentCall === 0 ? [existingRow] : [],
                error: null,
              }),
            upsert: (payload: Record<string, unknown>[]) => {
              upsertPayloads.push(...payload);
              return builder;
            },
            then: undefined as
              | ((onfulfilled?: (value: unknown) => unknown) => Promise<unknown>)
              | undefined,
          };

          builder.then = (onfulfilled) =>
            Promise.resolve({
              data:
                currentCall === 1
                  ? upsertPayloads.map((payload) => ({
                      ...existingRow,
                      ...payload,
                      metadata: payload.metadata,
                      status: payload.status,
                      is_active: true,
                      updated_by: payload.updated_by ?? null,
                    }))
                  : null,
              error: null,
            }).then(onfulfilled);

          return builder;
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };
    vi.mocked(createServiceRoleClient).mockReturnValue(supabase as never);

    await syncAffaireRegisterMissingPieces({
      supabase: supabase as never,
      project: createProjectRow(),
      missingPieces: [
        {
          code: "missing_cctp",
          label: "CCTP non détecté",
          severity: "critical",
        },
      ],
      actorUserId: USER_ID,
    });

    expect(upsertPayloads).toHaveLength(1);
    expect(upsertPayloads[0]).toMatchObject({
      project_id: PROJECT_ID,
      sync_key: "missing_piece:missing_cctp",
      severity: "warning",
      status: "open",
      is_active: true,
      updated_by: USER_ID,
      metadata: {
        custom: "kept",
        severityDecision: { canonicalSeverity: "warning", mode: "canonical" },
        businessImpact: ["affects_hub_readiness"],
        structuredLocation: {
          scopeType: "project",
          scopeId: null,
          scopeRef: null,
          scopeLabel: "Affaire test",
          versionId: null,
          sourceDocumentId: null,
          sourceFileName: null,
        },
      },
    });
    expect(upsertPayloads[0]?.metadata).not.toHaveProperty("clientClarificationRequest");
    expect(upsertPayloads[0]?.metadata).not.toHaveProperty("continuationDecision");
    expect(upsertPayloads[0]?.metadata).not.toHaveProperty("continuationSource");
    expect(upsertPayloads[0]?.metadata).not.toHaveProperty("revalidationRequest");

    expect(eventPayloads).toHaveLength(1);
    expect(eventPayloads[0]).toMatchObject({
      entry_id: ENTRY_ID,
      actor_user_id: USER_ID,
      event_type: "reactivated",
      reason: "intake.missing_pieces_sync",
      before_payload: {
        status: "validated",
        is_active: false,
      },
      after_payload: {
        status: "open",
        is_active: true,
      },
    });
  });
});
