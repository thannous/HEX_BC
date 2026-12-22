import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(),
}));

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { continueAffaireRegisterWithHypothesis, updateAffaireRegisterEntryStatus } from "@/lib/affaires/register-edits-server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "66666666-6666-4666-8666-666666666666";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-03-13T10:00:00.000Z";

type EntryRow = {
  id: string;
  tenant_id: string;
  project_id: string;
  version_id: string | null;
  source_document_id: string | null;
  kind: "missing_piece" | "assumption";
  code: string;
  text: string;
  severity: "critical";
  status: "open" | "clarify_with_client" | "validated" | "rejected";
  origin_kind: "system";
  scope_type: "project";
  scope_id: string | null;
  scope_ref: string | null;
  scope_label: string;
  source_file_name: string;
  sync_key: string;
  is_active: boolean;
  metadata: Record<string, unknown>;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  created_by_profile: null;
  updated_by_profile: null;
};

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

function createEntryRow(
  overrides: Partial<EntryRow> = {},
): EntryRow {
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
    status: "open" as const,
    origin_kind: "system" as const,
    scope_type: "project" as const,
    scope_id: null,
    scope_ref: null,
    scope_label: "Affaire test",
    source_file_name: "plans.pdf",
    sync_key: "missing_piece:missing_plans",
    is_active: true,
    metadata: {},
    created_by: USER_ID,
    updated_by: USER_ID,
    created_at: NOW,
    updated_at: NOW,
    created_by_profile: null,
    updated_by_profile: null,
    ...overrides,
  };
}

function createClarifiedEntryRow() {
  return {
    ...createEntryRow(),
    status: "clarify_with_client" as const,
    metadata: {
      clientClarificationRequest: {
        status: "clarify_with_client",
        requestedAt: NOW,
        requestedByUserId: USER_ID,
        previousStatus: "open",
        comment: "Verifier le perimetre client.",
      },
    },
  };
}

function createSupabaseMock(options?: {
  entryRow?: ReturnType<typeof createEntryRow>;
  availableFile?: { id: string; file_name: string };
  updatedEntryRow?: ReturnType<typeof createEntryRow>;
}) {
  const eventPayloads: unknown[] = [];
  const updatePayloads: unknown[] = [];
  let registerEntriesCall = 0;
  const entryRow = options?.entryRow ?? createEntryRow();
  const updatedEntryRow = options?.updatedEntryRow ?? createClarifiedEntryRow();

  const supabase = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: USER_ID } },
      })),
    },
    rpc: vi.fn(async (name: string, params: Record<string, unknown>) => {
      if (name === "read_role_policy") return { data: null, error: null };
      if (name === "continue_register_with_assumption") {
        const metadata = params.p_metadata as { continuationDecision: { hypothesisEntryId: string } };
        return { data: { entry: { ...entryRow, metadata }, hypothesis: createEntryRow({
          kind: "assumption", id: metadata.continuationDecision.hypothesisEntryId,
        }) }, error: null };
      }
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
      return { data: updatedEntryRow, error: null };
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

      if (table === "affaire_intake_documents") {
        const query = {
          select: () => query,
          eq: (field: string, value: string) => {
            expect(value).toBe(field === "project_id" ? PROJECT_ID : "uploaded");
            return query;
          },
          is: (field: string, value: null) => {
            expect(["deleted_at","deletion_token"]).toContain(field);
            expect(value).toBeNull();
            return query;
          },
          in: async () => ({ data: options?.availableFile ? [options.availableFile] : [], error: null }),
        };
        return query;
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
          order: vi.fn().mockReturnThis(),
          range: vi.fn(async () => ({ data: [], count: 0, error: null })),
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
            data: entryRow,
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
            data: updatedEntryRow,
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

describe("updateAffaireRegisterEntryStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps the complete response for each schedule in the timeline", async () => {
    const {supabase, eventPayloads} = createSupabaseMock({ entryRow:createEntryRow({code:"missing_bpu_dqe"}) });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    const answers = ["Prix ".repeat(60).trim(), "Quantité ".repeat(34).trim()];
    await updateAffaireRegisterEntryStatus({projectId:PROJECT_ID, entryId:ENTRY_ID, expectedUpdatedAt:NOW,
      status:"validated", documents:answers.map(answer => ({reason:"answered" as const, answer}))});
    for (const answer of answers) expect(eventPayloads[0]).toMatchObject({after_payload:{comment:expect.stringContaining(answer)}});
  });

  it("asks to retry while the brief is being recorded", async () => {
    const {supabase} = createSupabaseMock();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    supabase.rpc.mockImplementation(async (name: string) => ({ data: null,
      error: name === "read_role_policy" ? null : { code: "55P03", message: "could not obtain lock on row" } }) as never);
    await expect(updateAffaireRegisterEntryStatus({projectId:PROJECT_ID, entryId:ENTRY_ID, expectedUpdatedAt:NOW, status:"validated", comment:"Repère fictif confirmé."}))
      .rejects.toMatchObject({ status: 409, message: "Le brief est en cours d’enregistrement. Réessayez dans un instant." });
  });

  it("refuses a stale continuation before creating an assumption", async () => {
    const {supabase} = createSupabaseMock();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(continueAffaireRegisterWithHypothesis({ projectId: PROJECT_ID, entryId: ENTRY_ID, expectedUpdatedAt:"old" }))
      .rejects.toThrow("Ce point a changé");
    expect(supabase.rpc).not.toHaveBeenCalledWith("continue_register_with_assumption", expect.anything());
  });

  it("creates an assumption only within the locked link operation", async () => {
    const { supabase, eventPayloads } = createSupabaseMock();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    const result = await continueAffaireRegisterWithHypothesis({ projectId: PROJECT_ID, entryId: ENTRY_ID });
    expect(result.hypothesisEntry?.id).toBeTruthy();
    expect(supabase.rpc).toHaveBeenCalledWith("continue_register_with_assumption", expect.objectContaining({
      p_tenant_id: TENANT_ID, p_project_id: PROJECT_ID, p_entry_id: ENTRY_ID, p_expected_at: NOW,
      p_metadata: expect.objectContaining({
        continuationDecision: expect.objectContaining({ hypothesisEntryId: result.hypothesisEntry?.id }),
      }),
      p_new_assumption: expect.objectContaining({ continuationSource: expect.objectContaining({ entryId: ENTRY_ID }) }),
    }));
    expect(eventPayloads).toEqual([]);
  });

  it.each(["absent", "not_supplied"] as const)("stores %s separately in the decision and history", async reason => {
    const {supabase, updatePayloads, eventPayloads} = createSupabaseMock({ entryRow:createEntryRow({code:"missing_cctp"}) });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await updateAffaireRegisterEntryStatus({projectId:PROJECT_ID, entryId:ENTRY_ID, expectedUpdatedAt:NOW,
      status:"rejected", documents:[{reason}], comment:"Décision fictive"});
    const decision = expect.objectContaining({ choices:[{reason}], decidedBy:USER_ID, comment:"Décision fictive" });
    expect(updatePayloads[0]).toMatchObject({ status:"rejected", metadata:{documentDecision:decision} });
    expect(eventPayloads[0]).toMatchObject({ after_payload:{documentDecision:decision} });
  });

  it("archives a simple answer to a missing pair without asserting the files exist", async () => {
    const {supabase,updatePayloads,eventPayloads} = createSupabaseMock({entryRow:createEntryRow({code:"missing_bpu_dqe"})});
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    const input = {projectId:PROJECT_ID,entryId:ENTRY_ID,expectedUpdatedAt:NOW,status:"validated" as const};
    const answer = {reason:"answered" as const, answer:"Le cadre est libre."};
    await expect(updateAffaireRegisterEntryStatus({...input,documents:[answer,{...answer,answer:" "}]})).rejects.toThrow();
    expect(updatePayloads).toHaveLength(0);
    await updateAffaireRegisterEntryStatus({...input,documents:[answer,answer]});
    const decision = {files:{}, choices:[answer,answer], decidedBy:USER_ID};
    expect(updatePayloads[0]).toMatchObject({metadata:{documentDecision:decision}});
    expect(eventPayloads[0]).toMatchObject({after_payload:{documentDecision:decision,comment:"BPU et DQE · Le cadre est libre."}});
  });

  it("retains the response and preserves the historical decision on reopening", async () => {
    const initial = createEntryRow({kind:"assumption", code:"brief_vigilance", metadata:{briefLink:{sources:[]}}});
    const answer = "Repère confirmé sur la coupe fictive.";
    const closed = { ...initial, status: "validated" as const, metadata:{...initial.metadata, resolution:answer, briefReason:answer} };
    const first = createSupabaseMock({ entryRow: initial, updatedEntryRow: closed });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(first.supabase as never);
    const input = { projectId: PROJECT_ID, entryId: ENTRY_ID, expectedUpdatedAt: NOW };
    const result = await updateAffaireRegisterEntryStatus({...input, status:"validated", comment:answer});
    expect(result.entry.resolution).toBe(answer);
    expect(first.updatePayloads[0]).toMatchObject({metadata:closed.metadata});
    expect(first.eventPayloads[0]).toMatchObject({actor_user_id:USER_ID, after_payload:{comment:answer}});
    const second = createSupabaseMock({ entryRow: closed, updatedEntryRow: initial });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(second.supabase as never);
    await updateAffaireRegisterEntryStatus({...input, status:"open"});
    expect(second.updatePayloads[0]).not.toHaveProperty("metadata.resolution");
    expect(second.updatePayloads[0]).not.toHaveProperty("metadata.briefReason");
    expect(second.eventPayloads[0]).toMatchObject({before_payload:{resolution:answer}});
  });

  it.each(["validated", "rejected"] as const)("requires a motive for %s but does not close an unanswered point", async status => {
    const {supabase, updatePayloads} = createSupabaseMock({ entryRow: createEntryRow({kind:"assumption", code:"brief_vigilance"}) });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(updateAffaireRegisterEntryStatus({projectId:PROJECT_ID, entryId:ENTRY_ID, expectedUpdatedAt:NOW,
      status})).rejects.toThrow(/motif/);
    expect(updatePayloads).toHaveLength(0);
  });

  it("refuses a technical decision from a previous set of sources", async () => {
    const {supabase, updatePayloads} = createSupabaseMock({ entryRow: createEntryRow({kind:"assumption", code:"brief_vigilance"}) });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(updateAffaireRegisterEntryStatus({projectId:PROJECT_ID, entryId:ENTRY_ID, expectedUpdatedAt:"old",
      status:"validated"})).rejects.toThrow("Ce contrôle a changé");
    expect(updatePayloads).toHaveLength(0);
  });

  it("does not accept stale decisions or a document outside the active dossier", async () => {
    const initial = createSupabaseMock();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(initial.supabase as never);
    const input = {projectId:PROJECT_ID,entryId:ENTRY_ID,status:"validated" as const,
      documents:[{reason:"found" as const,documentId:OWNER_ID}]};
    await expect(updateAffaireRegisterEntryStatus({...input, expectedUpdatedAt:"old"})).rejects.toThrow("Ce point a changé");
    expect(initial.updatePayloads).toHaveLength(0);
    const {supabase,updatePayloads} = createSupabaseMock();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(updateAffaireRegisterEntryStatus({...input, expectedUpdatedAt:NOW})).rejects.toThrow("pièce disponible");
    expect(updatePayloads).toHaveLength(0);
  });

  it("stores the server file name and refuses to close a pair when one document is awaited", async () => {
    const file = { id:OWNER_ID, file_name:"Bordereau fictif.xlsx" };
    const mockPair = () => createSupabaseMock({availableFile:file,entryRow:createEntryRow({code:"missing_bpu_dqe"})});
    const initial = mockPair();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(initial.supabase as never);
    const input = {projectId:PROJECT_ID,entryId:ENTRY_ID,expectedUpdatedAt:NOW,
      documents:[{reason:"found" as const,documentId:OWNER_ID},{reason:"waiting" as const}]};
    await expect(updateAffaireRegisterEntryStatus({...input,status:"validated"})).rejects.toThrow("incompatible");
    expect(initial.updatePayloads).toHaveLength(0);
    const {supabase, updatePayloads} = mockPair();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await updateAffaireRegisterEntryStatus({...input,status:"clarify_with_client"});
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0]).toMatchObject({ status:"clarify_with_client",metadata:{
      documentDecision:{choices:input.documents,files:{[OWNER_ID]:file.file_name}},
    }});
  });

  it("cancels the last client wait without inventing a response for either schedule", async () => {
    const decision = { choices: [{reason: "waiting"}, {reason: "pending"}],
      files: {}, comment: null, decidedAt: NOW, decidedBy: USER_ID };
    const {supabase, updatePayloads} = createSupabaseMock({ entryRow: createEntryRow({
      code: "missing_bpu_dqe", status: "clarify_with_client",
      metadata: {...createClarifiedEntryRow().metadata, documentDecision: decision},
    }) });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    const documents = [{reason: "pending" as const}, {reason: "pending" as const}];
    await updateAffaireRegisterEntryStatus({projectId: PROJECT_ID, entryId: ENTRY_ID, status: "open", expectedUpdatedAt: NOW, documents});
    expect(updatePayloads[0]).toMatchObject({status: "open", metadata: {documentDecision: {choices: documents}}});
    expect(updatePayloads[0]).not.toHaveProperty("metadata.clientClarificationRequest");
  });

  it("reopens a pair as a draft without losing the other answer", async () => {
    const decision = { choices: [{reason: "absent"}, {reason: "not_supplied"}],
      files: {}, comment: "Bordereaux", decidedAt: NOW, decidedBy: USER_ID };
    const {supabase, updatePayloads} = createSupabaseMock({ entryRow: createEntryRow({
      code: "missing_bpu_dqe", status: "rejected", metadata: {documentDecision: decision},
    }) });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await updateAffaireRegisterEntryStatus({projectId: PROJECT_ID, entryId: ENTRY_ID, status: "open"});
    expect(updatePayloads[0]).toMatchObject({status: "open", metadata: {previousSchedules: decision}});
    expect(updatePayloads[0]).not.toHaveProperty("metadata.documentDecision");
  });

  it("rejects client clarification transitions from resolved entries", async () => {
    const { supabase, eventPayloads, updatePayloads } = createSupabaseMock({
      entryRow: createEntryRow({ status: "validated" as const }),
      updatedEntryRow: createEntryRow({ status: "validated" as const }),
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      updateAffaireRegisterEntryStatus({
        projectId: PROJECT_ID,
        entryId: ENTRY_ID,
        status: "clarify_with_client",
        comment: "Verifier le perimetre client.",
      })
    ).rejects.toThrow(
      "Seules les entrées ouvertes peuvent être basculees en clarification client."
    );

    expect(updatePayloads).toHaveLength(0);
    expect(eventPayloads).toHaveLength(0);
  });

  it("keeps the owner and due date of an entry through a status change", async () => {
    const followUp = {
      ownerUserId: OWNER_ID,
      ownerName: "Marie Curie",
      dueDate: "2026-03-20",
      updatedAt: NOW,
      updatedByUserId: USER_ID,
      comment: null,
    };
    const clarified = createClarifiedEntryRow();
    const { supabase, updatePayloads } = createSupabaseMock({
      entryRow: createEntryRow({ metadata: { followUp } }),
      updatedEntryRow: { ...clarified, metadata: { ...clarified.metadata, followUp } },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const result = await updateAffaireRegisterEntryStatus({
      projectId: PROJECT_ID,
      entryId: ENTRY_ID,
      status: "clarify_with_client",
      comment: "Verifier le perimetre client.",
    });

    expect(updatePayloads).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ followUp }) }),
    ]);
    expect(result.entry.followUp).toEqual(followUp);
  });
});
