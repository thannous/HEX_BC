import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/role-policy-server", () => import("@/test/default-role-policy"));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(),
}));

// The confirmation commits through the server's RPC (launch-request-server.ts, pgTAP takeoff-launch-confirmation): here
// its answer for a brief that changed since the member read it.
vi.mock("@/lib/takeoff/launch-request-server", () => ({
  confirmAffaireBriefWithTakeoff: vi.fn().mockResolvedValue({ outcome: "conflict", takeoff: null }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "127.0.0.1:3000" }) }));
vi.mock("@/lib/affaires/register-sync-server", () => ({
  syncAffaireRegisterMissingPieces: vi.fn(),
}));

vi.mock("./intake-current-brief-server", () => ({ readIntakeBriefState: vi.fn() }));
import { readIntakeBriefState } from "./intake-current-brief-server";
import { normalizeAffaireBriefRow, normalizeAffaireBriefDraftFromRows, persistAffaireBriefDraft } from "./intake-brief-store";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import {
  updateAffaireBrief,
  confirmAffaireBrief,
} from "@/lib/affaires/intake-brief-server";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRIEF_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UPLOAD_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DOC_ALPHA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DOC_BETA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const DOC_LOT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const DOC_ASSUMPTION = "99999999-9999-4999-8999-999999999999";
const DOC_VIGILANCE = "88888888-8888-4888-8888-888888888888";
const DOC_SUMMARY = "77777777-7777-4777-8777-777777777777";
const NOW = "2026-03-07T10:00:00.000Z";

function createProjectRow() {
  return {
    id: PROJECT_ID,
    tenant_id: TENANT_ID,
    user_id: USER_ID,
    name: "Residence Horizon",
    reference: "AFF-001",
    client_name: "Client Demo",
    is_archived: false,
  };
}

function createBriefRow() {
  return {
    id: BRIEF_ID,
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    upload_id: UPLOAD_ID,
    created_by: USER_ID,
    updated_by: USER_ID,
    confirmed_by: USER_ID,
    status: "confirme" as const,
    summary: "Ancienne synthese",
    project_object: "Construction d'un batiment tertiaire",
    scope: ["Lot Alpha", "Lot Beta"],
    lots: ["Gros oeuvre"],
    received_pieces: ["Plans · plan.pdf"],
    assumptions: ["Hypothese A", "Hypothese B"],
    vigilance_points: ["Point A", "Point B"],
    missing_elements: ["DPGF manquant"],
    generation_metadata: {},
    last_generated_at: NOW,
    confirmed_at: NOW,
    created_at: NOW,
    updated_at: NOW,
  };
}

function createSourceRows() {
  return [
    {
      id: "10000000-0000-4000-8000-000000000001",
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      brief_id: BRIEF_ID,
      source_document_id: DOC_SUMMARY,
      created_by: USER_ID,
      block_key: "summary" as const,
      entry_index: 0,
      source_file_name: "note-synthese.pdf",
      rationale: null,
      created_at: NOW,
    },
    {
      id: "10000000-0000-4000-8000-000000000002",
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      brief_id: BRIEF_ID,
      source_document_id: DOC_ALPHA,
      created_by: USER_ID,
      block_key: "scope" as const,
      entry_index: 0,
      source_file_name: "alpha.pdf",
      rationale: null,
      created_at: NOW,
    },
    {
      id: "10000000-0000-4000-8000-000000000003",
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      brief_id: BRIEF_ID,
      source_document_id: DOC_BETA,
      created_by: USER_ID,
      block_key: "scope" as const,
      entry_index: 1,
      source_file_name: "beta.pdf",
      rationale: null,
      created_at: NOW,
    },
    {
      id: "10000000-0000-4000-8000-000000000004",
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      brief_id: BRIEF_ID,
      source_document_id: DOC_ASSUMPTION,
      created_by: USER_ID,
      block_key: "assumptions" as const,
      entry_index: 1,
      source_file_name: "hypothese-b.pdf",
      rationale: null,
      created_at: NOW,
    },
    {
      id: "10000000-0000-4000-8000-000000000005",
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      brief_id: BRIEF_ID,
      source_document_id: DOC_VIGILANCE,
      created_by: USER_ID,
      block_key: "vigilance_points" as const,
      entry_index: 1,
      source_file_name: "point-b.pdf",
      rationale: "Point conserve",
      created_at: NOW,
    },
    {
      id: "10000000-0000-4000-8000-000000000006",
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      brief_id: BRIEF_ID,
      source_document_id: DOC_LOT,
      created_by: USER_ID,
      block_key: "lots" as const,
      entry_index: 0,
      source_file_name: "lot-go.pdf",
      rationale: null,
      created_at: NOW,
    },
  ];
}

function createSupabaseContext(briefRow = createBriefRow(),
  sourceRows: Parameters<typeof normalizeAffaireBriefDraftFromRows>[0]["sources"] = createSourceRows()) {
  const projectRow = createProjectRow();
  const insertedEventPayloads: Array<Record<string, unknown>> = [];
  const rpc = vi.fn(async (name: string, input: {
    p_project_id: string; p_brief_id: string; p_expected_updated_at: string; p_sources: unknown[];
    p_changes: Pick<ReturnType<typeof createBriefRow>, "scope" | "vigilance_points" | "summary" | "assumptions" | "missing_elements">
      & { generation_metadata: Record<string, unknown> };
  }) => {
    expect(name).toBe("save_affaire_brief_edit");
    return { data: input.p_project_id === projectRow.id && input.p_brief_id === briefRow.id &&
      input.p_expected_updated_at === briefRow.updated_at, error: null };
  });

  const from = vi.fn((table: string) => {
    if (table === "estimate_projects") {
      const builder = {
        select: vi.fn(),
        eq: vi.fn(),
        maybeSingle: vi.fn(async () => ({
          data: projectRow,
          error: null,
        })),
      };

      builder.select.mockReturnValue(builder);
      builder.eq.mockReturnValue(builder);

      return builder;
    }

    if (table === "affaire_briefs") {
      return {
        select: vi.fn(() => {
          const builder = {
            eq: vi.fn(),
            order: vi.fn(() => ({
              maybeSingle: async () => ({
                data: briefRow,
                error: null,
              }),
            })),
          };

          builder.eq.mockReturnValue(builder);

          return builder;
        }),
      };
    }

    if (table === "affaire_brief_source_links") {
      return {
        select: vi.fn(() => {
          const builder = {
            eq: vi.fn((column: string, value: string) => {
              expect([column, value]).toEqual(["brief_id", briefRow.id]);
              return builder;
            }),
            order: vi.fn(() => builder),
            range: vi.fn(async (from: number, to: number) => ({
              data: sourceRows.slice(from, to + 1),
              count: sourceRows.length,
              error: null,
            })),
          };
          return builder;
        }),
      };
    }

    if (table === "affaire_intake_events") {
      return {
        insert: vi.fn(async (values: Record<string, unknown>) => {
          insertedEventPayloads.push(values);
          return { error: null };
        }),
      };
    }

    throw new Error(`Unexpected from() table call: ${table}`);
  });

  return {
    context: {
      supabase: { from, rpc },
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "engineer",
    },
    rpc,
    insertedEventPayloads,
  };
}

describe("affaire intake server brief regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects confirmation of a stale brief version", async () => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    await expect(confirmAffaireBrief({ plans: [], projectId: PROJECT_ID, expectedUpdatedAt: "2026-01-01T00:00:00.000Z" }))
      .rejects.toMatchObject({ status: 409 });
    expect(rpc).not.toHaveBeenCalled();
    const { confirmAffaireBriefWithTakeoff } = await import("@/lib/takeoff/launch-request-server");
    expect(vi.mocked(confirmAffaireBriefWithTakeoff)).toHaveBeenCalledWith(expect.objectContaining({
      projectId: PROJECT_ID, expectedUpdatedAt: "2026-01-01T00:00:00.000Z", notice: null }));
  });

  it("refuses a confirmation while the dossier is being written, in words about the dossier", async () => {
    const { context } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    const { confirmAffaireBriefWithTakeoff } = await import("@/lib/takeoff/launch-request-server");
    vi.mocked(confirmAffaireBriefWithTakeoff).mockResolvedValueOnce({ outcome: "busy", takeoff: null });
    await expect(confirmAffaireBrief({ plans: [], projectId: PROJECT_ID, expectedUpdatedAt: "2026-01-01T00:00:00.000Z" }))
      .rejects.toMatchObject({ status: 409, message: "Le dossier est en cours de mise à jour. Actualisez-le, puis confirmez à nouveau." });
  });

  it.each([undefined, "2026-03-05T07:00:00.000Z"])("requires the revision that was edited for a change of object (%s)", async expectedUpdatedAt => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    await expect(updateAffaireBrief({ projectId: PROJECT_ID, expectedUpdatedAt, projectObject: "Atelier" }))
      .rejects.toMatchObject({ status: 409 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps a corrected object on reload and regeneration without attributing it to the original source", async () => {
    const row = { ...createBriefRow(), generation_metadata: { scope_instruction: { text: "Atelier uniquement", mode: "areas" } } };
    const source = createSourceRows()[0];
    const inventory = { ...source, block_key: "received_pieces" as const };
    const { context, rpc } = createSupabaseContext(row, [inventory, { ...source, id: "10000000-0000-4000-8000-000000000007", block_key: "project_object" }]);
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    const projectObject = "Rénovation de l’atelier";
    await updateAffaireBrief({ projectId: PROJECT_ID, expectedUpdatedAt: NOW, projectObject });
    const { p_changes, p_sources } = rpc.mock.calls[0][1];
    expect(p_changes.generation_metadata).toMatchObject({ study_object: projectObject, scope_instruction: row.generation_metadata.scope_instruction });
    expect(p_sources).toEqual([expect.objectContaining({ blockKey: "received_pieces", sourceDocumentId: DOC_SUMMARY })]);
    const brief = { ...row, ...p_changes };
    const draft = normalizeAffaireBriefDraftFromRows({ brief, sources: [inventory] });
    expect(draft.projectObject).toBe(projectObject);
    const publish = vi.fn().mockResolvedValue({ error: null });
    const refreshed = await persistAffaireBriefDraft({
      supabase: context.supabase as never, service: { rpc: publish } as never, project: createProjectRow(),
      uploadId: UPLOAD_ID, expectedRevision: "nouveau dossier", expectedBriefUpdatedAt: NOW, leaseToken: null,
      existing: { brief, sources: [inventory], draft },
      draft: { ...draft, projectObject: "Bâtiment complet", sources: [
        ...draft.sources, { ...draft.sources[0], blockKey: "project_object" },
      ] },
    });
    expect(refreshed?.projectObject).toBe(projectObject);
    expect(refreshed?.sources).toEqual(draft.sources);
    const stored = { ...brief, ...publish.mock.calls[0][1].p_draft };
    expect(stored.project_object).toBe(row.project_object);
    expect(normalizeAffaireBriefDraftFromRows({ brief: stored, sources: [inventory] }).projectObject).toBe(projectObject);
  });

  it("keeps the existing instruction on regeneration, ignoring any instruction from a generator", async () => {
    const rule = { text: "Atelier uniquement", mode: "areas" } as const;
    const brief = { ...createBriefRow(), generation_metadata: { scope_instruction: rule } };
    const draft = normalizeAffaireBriefDraftFromRows({ brief, sources: [] });
    expect(draft.scopeInstruction).toEqual(rule);
    const rpc = vi.fn().mockResolvedValue({ error: null });
    const result = await persistAffaireBriefDraft({
      supabase: createSupabaseContext().context.supabase as never, service: { rpc } as never, project: createProjectRow(),
      uploadId: UPLOAD_ID, expectedRevision: "test", expectedBriefUpdatedAt: NOW, leaseToken: null,
      briefNotes: { revision: PROJECT_ID, analyzed: true },
      existing: { brief, sources: [], draft },
      draft: { ...draft, pricingScopeProposal: "Atelier hors annexes", scope: ["Ensemble des locaux"], scopeInstruction: { mode: "filters", text: "Tous les lots" } },
    });
    expect(result?.scopeInstruction).toEqual(rule);
    const reloaded = normalizeAffaireBriefDraftFromRows({
      brief: { ...brief, generation_metadata: rpc.mock.calls[0][1].p_draft.generation_metadata }, sources: [],
    });
    expect(reloaded.scopeInstruction).toEqual(rule);
    expect(reloaded.pricingScopeProposal).toBe("Atelier hors annexes");
    expect(rpc).toHaveBeenCalledWith("publish_affaire_intake_brief", expect.objectContaining({
      p_draft: expect.objectContaining({ generation_metadata: expect.objectContaining({
        scope_instruction: rule, pricing_scope_proposal: "Atelier hors annexes", pricing_notes_receipt: { revision: PROJECT_ID, analyzed: true },
      }) }),
    }));
  });

  it("retains edits through two refreshes and a change of owner without reusing unrelated evidence", async () => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    const note = "Prévoir les découpes hors porte.";
    await updateAffaireBrief({
      projectId: PROJECT_ID, expectedUpdatedAt: NOW,
      vigilancePoints: ["Point B", note], summary: "Consignes pour la salle.",
      scope: ["Lot Alpha", "Sol de la salle"], assumptions: ["Pose collée"], missingElements: ["Détail du seuil"],
    });
    const changes = rpc.mock.calls[0][1].p_changes;
    expect(changes.generation_metadata.member_edits).toEqual({
      vigilance_points: [1], scope: [1], assumptions: [0], missing_elements: [0], summary: true,
    });
    const brief = { ...createBriefRow(), ...changes };
    const draft = normalizeAffaireBriefDraftFromRows({ brief, sources: [] });
    const publish = vi.fn().mockResolvedValue({ error: null });
    const source = { blockKey: "vigilance_points" as const, sourceDocumentId: DOC_ALPHA,
      sourceFileName: "annexe.pdf", entryIndex: 0, rationale: null };
    const generated = {
      ...draft, summary: "Résumé calculé", scope: ["Nouvelle zone"], assumptions: [], missingElements: [],
      vigilancePoints: [note.toLowerCase(), "Relire l’annexe", "RELIRE L’ANNEXE"],
      sources: [source, { ...source, entryIndex: 1 }, { ...source, blockKey: "summary" as const },
        { ...source, entryIndex: 2 }, { ...source, entryIndex: 2, sourceDocumentId: DOC_BETA }],
    };
    const params = { supabase: context.supabase as never, service: { rpc: publish } as never,
      project: createProjectRow(), uploadId: UPLOAD_ID, expectedRevision: "révision suivante",
      expectedBriefUpdatedAt: NOW, leaseToken: null };
    const result = await persistAffaireBriefDraft({ ...params, existing: { brief, sources: [], draft }, draft: generated });
    expect(result).toMatchObject({
      summary: "Consignes pour la salle.", scope: ["Sol de la salle", "Nouvelle zone"], assumptions: ["Pose collée"],
      missingElements: ["Détail du seuil"], vigilancePoints: [note, "Relire l’annexe"],
      sources: [{ ...source, entryIndex: 1 }, { ...source, entryIndex: 1, sourceDocumentId: DOC_BETA }],
    });
    const first = publish.mock.calls[0][1];
    expect(first.p_draft.generation_metadata.member_edits.vigilance_points).toEqual([0]);
    expect(first.p_expected_brief_updated_at).toBe(NOW);
    const reloaded = normalizeAffaireBriefDraftFromRows({ brief: { ...brief, ...first.p_draft }, sources: [] });
    expect(reloaded.vigilancePoints).toEqual([note, "Relire l’annexe"]);
    const again = await persistAffaireBriefDraft({
      ...params, project: { ...params.project, user_id: DOC_BETA }, expectedRevision: "nouveau responsable",
      existing: { brief: { ...brief, ...first.p_draft }, sources: [], draft: result! },
      draft: { ...generated, vigilancePoints: ["Autre alerte"], sources: [source] },
    });
    expect(again?.vigilancePoints).toEqual([note, "Autre alerte"]);
    expect(again?.sources).toEqual([{ ...source, entryIndex: 1 }]);
  });

  it("keeps a legacy unsourced team note on refresh, but not a removed document's warning", async () => {
    const brief = createBriefRow();
    const sources = createSourceRows();
    const draft = normalizeAffaireBriefDraftFromRows({ brief, sources });
    const rpc = vi.fn().mockResolvedValue({ error: null });
    const result = await persistAffaireBriefDraft({
      supabase: createSupabaseContext().context.supabase as never, service: { rpc } as never, project: createProjectRow(),
      uploadId: UPLOAD_ID, expectedRevision: "test", expectedBriefUpdatedAt: NOW, leaseToken: null,
      existing: { brief, sources, draft }, draft: { ...draft, vigilancePoints: [], sources: [] },
    });
    expect(result?.vigilancePoints).toEqual(["Point A"]);
    expect(rpc.mock.calls[0][1].p_draft.generation_metadata.member_edits).toEqual({ vigilance_points: [0] });
  });

  it("checks freshness and eligibility before saving selected effects, preserving the proposal from notes", async () => {
    const item = { id: DOC_ALPHA, status: "validated", source: null, reason: "Commande partielle",
      subject: "Périmètre", target: "takeoff", effect: "Limiter au hall.", conflict: null };
    const review = { method: "ai", items: [item, { ...item, id: DOC_BETA, status: "rejected", target: "record" }] };
    const row = { ...createBriefRow(), generation_metadata: { pricing_scope_proposal: "Atelier", decision_review: review } };
    Object.assign(row, { status: "a_confirmer", confirmed_at: null, confirmed_by: null });
    const { context, rpc } = createSupabaseContext(row);
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    const input = { projectId: PROJECT_ID, expectedUpdatedAt: NOW, decisionSelection: [DOC_ALPHA],
      scopeInstruction: { mode: "areas" as const, text: "Limiter au hall." } };
    for (const decisionSelection of [[DOC_BETA], [DOC_ALPHA, DOC_ALPHA], [USER_ID]]) {
      await expect(updateAffaireBrief({ ...input, decisionSelection })).rejects.toThrow(/Actualisez/);
    }
    await expect(updateAffaireBrief({ ...input, scopeInstruction: null })).rejects.toThrow(/Relisez/);
    vi.mocked(readIntakeBriefState).mockResolvedValueOnce("required").mockResolvedValueOnce("current");
    await expect(updateAffaireBrief(input)).rejects.toThrow(/Actualisez le brief/);
    expect(rpc).not.toHaveBeenCalled();
    await updateAffaireBrief(input);
    expect(rpc.mock.calls[0][1].p_changes.generation_metadata).toMatchObject({
      decision_review: { ...review, accepted: [DOC_ALPHA] }, scope_instruction: input.scopeInstruction, pricing_scope_proposal: "Atelier",
    });
  });

  it("checks freshness again when saving a pricing suggestion even if the brief timestamp is unchanged", async () => {
    const row = { ...createBriefRow(), generation_metadata: { pricing_scope_proposal: "Atelier" } };
    const { context, rpc } = createSupabaseContext(row);
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    vi.mocked(readIntakeBriefState).mockResolvedValueOnce("required").mockResolvedValueOnce("current");
    const save = () => updateAffaireBrief({ projectId: PROJECT_ID, expectedUpdatedAt: row.updated_at,
      scopeInstruction: { mode: "areas", text: "Atelier" } });
    await expect(save()).rejects.toThrow(/Actualisez le brief/);
    expect(rpc).not.toHaveBeenCalled();
    await save();
    expect(rpc).toHaveBeenCalledWith("save_affaire_brief_edit", expect.objectContaining({
      p_changes: expect.objectContaining({ generation_metadata: expect.objectContaining({ pricing_scope_proposal: null }) }),
    }));
  });

  it("saves the human instruction separately from the generated observations", async () => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    const scopeInstruction = { mode: "areas", text: "Atelier uniquement" } as const;
    await updateAffaireBrief({ projectId: PROJECT_ID, scopeInstruction });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("save_affaire_brief_edit", expect.objectContaining({
      p_changes: expect.objectContaining({ scope: ["Lot Alpha", "Lot Beta"],
        generation_metadata: expect.objectContaining({ scope_instruction: scopeInstruction }) }),
    }));
  });

  it.each([
    { edited: true, lots: ["Gros oeuvre"], kept: ["Gros oeuvre"], linked: [DOC_LOT] },
    { edited: true, lots: [], kept: [], linked: [] },
    { edited: false, lots: ["Gros oeuvre"], kept: ["Lot détecté"], linked: [DOC_ALPHA] },
  ])("regenerates with edited=$edited and lots=$lots, retaining only current evidence", async ({ edited, lots, kept, linked }) => {
    const brief = { ...createBriefRow(), lots, generation_metadata: { lots_edited: edited } };
    const priorLot = createSourceRows().find(source => source.block_key === "lots")!;
    const sources = [priorLot, { ...priorLot, source_document_id: DOC_BETA }];
    const draft = normalizeAffaireBriefDraftFromRows({ brief, sources });
    const rpc = vi.fn().mockResolvedValue({ error: null });
    const inventory = [DOC_LOT, DOC_ALPHA].map((sourceDocumentId, entryIndex) => ({
      sourceDocumentId, sourceFileName: `pièce-${entryIndex}.pdf`, entryIndex, blockKey: "received_pieces" as const, rationale: null,
    }));
    const result = await persistAffaireBriefDraft({
      supabase: createSupabaseContext().context.supabase as never, service: { rpc } as never, project: createProjectRow(),
      uploadId: UPLOAD_ID, expectedRevision: "test", expectedBriefUpdatedAt: NOW, leaseToken: null,
      existing: { brief, sources, draft },
      draft: { ...draft, lots: ["Lot détecté"], receivedPieces: inventory.map(source => source.sourceFileName),
        sources: [...inventory, { ...inventory[1], blockKey: "lots", entryIndex: 0 }] },
    });
    expect(result?.lots).toEqual(kept);
    expect(result?.sources.filter(source => source.blockKey === "lots").map(source => source.sourceDocumentId)).toEqual(linked);
    expect(result?.sources.filter(source => source.blockKey === "received_pieces")).toEqual(inventory);
    expect(rpc.mock.calls[0][1].p_draft.generation_metadata.lots_edited).toBe(edited || undefined);
    expect(rpc.mock.calls[0][1].p_draft.lots).toEqual(kept);
  });

  it("keeps both document associations when the brief scope is reordered", async () => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    await updateAffaireBrief({ projectId: PROJECT_ID, scope: ["Lot Beta", "Lot Alpha"] });
    const sources = expect.arrayContaining([
      expect.objectContaining({ blockKey: "scope", entryIndex: 0, sourceDocumentId: DOC_BETA }),
      expect.objectContaining({ blockKey: "scope", entryIndex: 1, sourceDocumentId: DOC_ALPHA }),
    ]);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("save_affaire_brief_edit", expect.objectContaining({ p_sources: sources }));
  });

  it.each([{ lots: undefined }, { lots: ["Peinture", "Lot Ventilation (VMC)."] }])(
    "keeps historical citations and adjacent lots aligned when editing with lots $lots", async ({ lots }) => {
      const row = { ...createBriefRow(), lots: ["Ventilation (VMC).", "VENTILATION (VMC)", "Peinture"] };
      const base = createSourceRows().find(source => source.block_key === "lots")!;
      const { context, rpc } = createSupabaseContext(row, [
        base,
        { ...base, id: "10000000-0000-4000-8000-000000000008", entry_index: 1 },
        { ...base, id: "10000000-0000-4000-8000-000000000009", source_document_id: DOC_ALPHA, entry_index: 1 },
        { ...base, id: "10000000-0000-4000-8000-000000000010", source_document_id: DOC_BETA, entry_index: 2 },
      ]);
      vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
      await updateAffaireBrief({ projectId: PROJECT_ID, summary: "Synthèse revue", expectedUpdatedAt: NOW, lots });
      const { p_changes, p_sources } = rpc.mock.calls[0][1];
      expect(p_changes).toMatchObject({ lots: lots ? ["Peinture", "Lot Ventilation (VMC)"] : ["Ventilation (VMC)", "Peinture"] });
      expect(p_changes.generation_metadata.lots_edited).toBe(lots ? true : undefined);
      expect(p_sources).toHaveLength(3);
      expect(p_sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ sourceDocumentId: DOC_LOT, entryIndex: lots ? 1 : 0 }),
        expect.objectContaining({ sourceDocumentId: DOC_ALPHA, entryIndex: lots ? 1 : 0 }),
        expect.objectContaining({ sourceDocumentId: DOC_BETA, entryIndex: lots ? 0 : 1 }),
      ]));
    }
  );

  it.each([undefined, "Périmètre du chantier revu par l’équipe"])("drops only the generated lot list from a previous fallback object (%s)", async study_object => {
    const row = { ...createBriefRow(), lots: ["Plomberie", "Peinture"],
      project_object: "Atelier · lots Plomberie, Peinture", generation_metadata: { study_object } };
    const { context, rpc } = createSupabaseContext(row);
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    await updateAffaireBrief({ projectId: PROJECT_ID, expectedUpdatedAt: NOW, lots: ["Plomberie"] });
    const { p_changes } = rpc.mock.calls[0][1];
    const draft = normalizeAffaireBriefDraftFromRows({ brief: { ...row, ...p_changes }, sources: [] });
    expect(draft.projectObject).toEqual(study_object ?? "Atelier");
    expect(draft.lotsEdited).toBe(true);
  });

  it("saves the lots with the same revision and retains only the original lot's source", async () => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    await updateAffaireBrief({ projectId: PROJECT_ID, expectedUpdatedAt: NOW, lots: ["08 Plomberie", "Gros oeuvre"] });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("save_affaire_brief_edit", expect.objectContaining({
      p_expected_updated_at: NOW, p_changes: expect.objectContaining({ lots: ["08 Plomberie", "Gros oeuvre"],
        generation_metadata: expect.objectContaining({ lots_edited: true }) }),
      p_sources: expect.arrayContaining([expect.objectContaining({ blockKey: "lots", entryIndex: 1, sourceDocumentId: DOC_LOT })]),
    }));
    expect(rpc.mock.calls[0][1].p_sources).not.toContainEqual(expect.objectContaining({ blockKey: "lots", entryIndex: 0 }));
  });

  it("marks an explicitly emptied lot list as edited", async () => {
    const { context, rpc } = createSupabaseContext();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);
    await updateAffaireBrief({ projectId: PROJECT_ID, expectedUpdatedAt: NOW, lots: [] });
    expect(rpc).toHaveBeenCalledWith("save_affaire_brief_edit", expect.objectContaining({
      p_changes: expect.objectContaining({ lots: [], generation_metadata: expect.objectContaining({ lots_edited: true }) }),
    }));
    expect(rpc.mock.calls[0][1].p_sources).not.toContainEqual(expect.objectContaining({ blockKey: "lots" }));
  });

  it("rebuilds brief source links and resyncs assumptions after manual edits", async () => {
    const { context, rpc, insertedEventPayloads } =
      createSupabaseContext();

    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);

    const result = await updateAffaireBrief({
      projectId: PROJECT_ID,
      summary: "Synthese reecrite",
      scope: ["Lot Beta", "Lot Gamma"],
      vigilancePoints: ["Point B"],
      assumptions: ["Hypothese B", "Hypothese C"],
    });

    expect(result).toEqual({
      ok: true,
      status: "a_confirmer",
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("save_affaire_brief_edit", {
      p_project_id: PROJECT_ID,
      p_brief_id: BRIEF_ID,
      p_expected_updated_at: NOW,
      p_changes: expect.objectContaining({
        summary: "Synthese reecrite",
        scope: ["Lot Beta", "Lot Gamma"],
        vigilance_points: ["Point B"],
        assumptions: ["Hypothese B", "Hypothese C"],
      }),
      p_sources: [
        expect.objectContaining({ blockKey: "scope", entryIndex: 0, sourceDocumentId: DOC_BETA }),
        expect.objectContaining({ blockKey: "assumptions", entryIndex: 0, sourceDocumentId: DOC_ASSUMPTION }),
        expect.objectContaining({ blockKey: "vigilance_points", entryIndex: 0, sourceDocumentId: DOC_VIGILANCE, rationale: "Point conserve" }),
        expect.objectContaining({ blockKey: "lots", entryIndex: 0, sourceDocumentId: DOC_LOT }),
      ],
    });
    expect(insertedEventPayloads).toEqual([
      expect.objectContaining({
        upload_id: UPLOAD_ID,
        actor_user_id: USER_ID,
        event_type: "brief.updated",
        after_payload: expect.objectContaining({
          status: "a_confirmer",
          summary: "Synthese reecrite",
          scope_count: 2,
          assumption_count: 2,
        }),
      }),
    ]);
  });

  it("keeps confirmed briefs confirmed when a save normalizes to the same content", async () => {
    const { context, rpc, insertedEventPayloads } =
      createSupabaseContext();

    vi.mocked(getAuthenticatedContext).mockResolvedValue(context as never);

    const result = await updateAffaireBrief({
      projectId: PROJECT_ID,
      summary: "  Ancienne synthese  ",
      scope: ["Lot Alpha", " Lot Beta ", "Lot Alpha"],
      vigilancePoints: ["Point A", "Point B"],
      assumptions: ["Hypothese A", " Hypothese B "],
    });

    expect(result).toEqual({
      ok: true,
      status: "confirme",
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(insertedEventPayloads).toEqual([]);
  });
});

it("keeps all 750 characters and distinct endings when reopening a stored brief", () => {
  const values = ["A", "B"].map(end => "é".repeat(749) + end);
  const fields = { scope: values, assumptions: values, vigilance_points: values, missing_elements: values };
  expect(normalizeAffaireBriefRow({ ...fields, id: "brief", status: "a_confirmer", summary: "Résumé", project_object: "Bureau" }))
    .toMatchObject(fields);
});
