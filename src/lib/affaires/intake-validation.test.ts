import { beforeEach, describe, expect, it, vi } from "vitest";

const localPdf = vi.hoisted(() => ({ read: vi.fn(), download: vi.fn() }));
vi.mock("@/lib/pdf/page-render-server", () => ({ renderPdfPages: localPdf.read }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));
vi.mock("@/lib/auth/role-policy-server", () => import("@/test/default-role-policy"));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn() }));
vi.mock("@/lib/affaires/intake-plan-sync", () => ({ syncTakeoffPlanSetFromAffaireIntake: vi.fn() }));
vi.mock("@/lib/affaires/plan-presence", () => ({
  hasStoredIntakePlan: vi.fn().mockResolvedValue(true), hasStoredStandalonePlan: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn(() => ({})) }));
vi.mock("@/lib/affaires/register-sync-server", () => ({
  syncAffairePlanGap: vi.fn(), syncAffaireRegisterFromBrief: vi.fn(), syncAffaireRegisterMissingPieces: vi.fn(),
}));

import { generateAffaireBriefDraft } from "./intake-brief-generation";
import { retryAffaireDocumentAnalysis } from "./intake-analysis-server";
import { normalizeDocumentRow } from "./intake-rows";
import { after } from "next/server";
import { reclassifyAffaireDocument as classifyOne, reclassifyAffaireDocuments } from "@/app/dashboard/affaires/_actions/intake";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { reclassifyAffaireDocument } from "@/lib/affaires/intake-document-edits-server";
import { syncTakeoffPlanSetFromAffaireIntake } from "@/lib/affaires/intake-plan-sync";
import { AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE } from "@/lib/affaires/intake";

const tenantId = "22222222-2222-4222-8222-222222222222";
const userId = "11111111-1111-4111-8111-111111111111";
const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const uploadId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const documentId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const briefId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const classifiedAt = "2026-11-01T10:00:00.000Z";
type Row = Record<string, unknown>;

function harness(options: { active?: boolean; enrolled?: () => boolean; conflict?: boolean; document?: Row; brief?: Row | null; role?: string; owner?: string } = {}) {
  const document: Row = {
    id: documentId, tenant_id: tenantId, project_id: projectId, upload_id: uploadId, created_by: userId,
    storage_path: `${tenantId}/${projectId}/plan.pdf`, file_name: "plan-fictif.pdf", mime_type: "application/pdf", size_bytes: 4000,
    upload_status: "uploaded", classification_status: "classified", document_kind: "plans", document_priority: "secondary",
    confidence: 0.99, issues: [], classification_source: "ai", classified_by: null, classified_at: classifiedAt,
    manually_overridden_at: null, created_at: classifiedAt, updated_at: classifiedAt,
    plan_copy_generation: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
    ...options.document,
  };
  const brief: Row = {
    id: briefId, project_id: projectId, tenant_id: tenantId, upload_id: uploadId, created_by: userId, updated_by: userId,
    status: "confirme", summary: "Synthèse confirmée par le client", project_object: "Périmètre conservé",
    scope: ["Périmètre validé"], lots: [], received_pieces: ["Plan fictif"], assumptions: [], vigilance_points: [],
    missing_elements: [], generation_metadata: { resolved_plan_gap_indexes: [0] },
    confirmed_at: classifiedAt, confirmed_by: userId, last_generated_at: classifiedAt, created_at: classifiedAt, updated_at: classifiedAt,
    ...(options.brief ?? {}),
  };
  const tables: Record<string, Row[]> = {
    estimate_projects: [{ id: projectId, tenant_id: tenantId, user_id: options.owner ?? userId, name: "Affaire fictive", reference: null, client_name: null, is_archived: false }],
    affaire_intake_uploads: [{ id: uploadId, tenant_id: tenantId, project_id: projectId, status: options.document?.classification_status === "awaiting_launch" ? "deposited" : "ready" }],
    affaire_intake_documents: [document], affaire_briefs: options.brief === null ? [] : [brief], affaire_intake_events: [], affaire_brief_source_links: [],
  };
  const supabase = { storage: { from: () => ({ download: localPdf.download }) }, from: (table: string) => {
    const rows = tables[table];
    if (!rows) throw new Error(`Unexpected table: ${table}`);
    let operation = "select";
    let values: Row | Row[] = {};
    const filters: Array<(row: Row) => boolean> = [];
    const execute = (single: boolean) => {
      let matching = rows.filter((row) => filters.every((filter) => filter(row)));
      if (operation === "update") {
        if (options.conflict && table === "affaire_intake_documents") matching = [];
        matching.forEach((row) => Object.assign(row, values));
      } else if (operation === "insert") {
        matching = (Array.isArray(values) ? values : [values]).map((value) => ({ id: briefId, created_at: classifiedAt, updated_at: classifiedAt, ...value }));
        rows.push(...matching);
      } else if (operation === "delete") {
        matching.forEach((row) => rows.splice(rows.indexOf(row), 1));
      }
      return Promise.resolve({ data: single ? matching[0] ?? null : matching, error: null });
    };
    const query = {
      select: () => query, order: () => query, limit: () => query,
      contains: (key: string, value: Row) => {
        filters.push(row => Object.entries(value).every(([field, expected]) => (row[key] as Row)?.[field] === expected));
        return query;
      },
      neq: (key: string, value: unknown) => { filters.push(row => row[key] !== value); return query; },
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query; },
      is: (key: string, value: unknown) => { filters.push((row) => (row[key] ?? null) === value); return query; },
      in: (key: string, list: unknown[]) => { filters.push((row) => list.includes(row[key])); return query; },
      update: (input: Row) => { operation = "update"; values = input; return query; },
      insert: (input: Row | Row[]) => { operation = "insert"; values = input; return query; },
      delete: () => { operation = "delete"; return query; },
      maybeSingle: () => execute(true), single: () => execute(true),
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => execute(false).then(resolve, reject),
    };
    return query;
  } };
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: async (name: string, args: Row) => {
    if (name === "intake_current_brief_active") return { data: options.active === true, error: null };
    if (name === "read_affaire_intake_brief_state") return { data: options.enrolled?.() === false ? "legacy" : "required", error: null };
    if (name === "intake_payer_can_write") return { data: true, error: null };
    if (name === "read_affaire_intake_brief_inputs") return { data: { project: tables.estimate_projects[0],
      documents: [document], missing_piece_codes: [], revision: "fictional", brief_updated_at: tables.affaire_briefs[0]?.updated_at ?? null }, error: null };
    if (name !== "publish_affaire_intake_brief") throw new Error("Unexpected service call");
    Object.assign(brief, args.p_draft, { status: "a_confirmer" });
    tables.affaire_briefs = [brief];
    return { data: briefId, error: null };
  } } as never);
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId, tenantId, tenantRole: options.role ?? "admin", supabase } as never);
  return { document, brief, tables };
}

async function runPlanReconciliation() {
  const task = vi.mocked(after).mock.calls[0]?.[0];
  if (typeof task !== "function") throw new Error("Plan reconciliation was not scheduled.");
  await task();
}

describe("human classification confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(callStructuredAi).mockResolvedValue({ data: null } as never);
    vi.mocked(syncTakeoffPlanSetFromAffaireIntake).mockResolvedValue({ syncedDocumentCount: 0, removedDocumentCount: 0 });
  });

  it("saves a batch role, changes it, and clears it when returning to a generic or primary category", async () => {
    const { document, tables } = harness({ document: { document_kind: "annexes", classification_status: "awaiting_launch" } });
    const first = { documentId, category: "annexes" as const, documentUse: "planning" as const };
    await expect(reclassifyAffaireDocuments({ projectId, documents: [first] })).resolves.toEqual([{ documentId, error: null }]);
    expect(document.extracted_metadata).toMatchObject({ documentUse: "planning" });
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
    await classifyOne({ ...first, projectId, documentUse: "reference_estimate" });
    expect(document).toMatchObject({ document_kind: "annexes", document_priority: "secondary",
      extracted_metadata: { documentUse: "reference_estimate" } });
    expect(tables.affaire_intake_events[1]).toMatchObject({ before_payload: { document_use: "planning" },
      after_payload: { document_use: "reference_estimate" } });
    await classifyOne({ documentId, category: "annexes", projectId });
    expect(document.extracted_metadata).not.toHaveProperty("documentUse");
    await classifyOne({ documentId, category: "annexes", projectId, consultationRules: true });
    await classifyOne({ ...first, projectId, documentUse: "methodology" });
    expect(document.extracted_metadata).toMatchObject({ documentUse: "methodology", consultationRules: false });
    await classifyOne({ documentId, category: "cctp", projectId });
    expect(document.extracted_metadata).not.toHaveProperty("documentUse");
  });

  it("rejects contradictory roles in both actions before changing a document", async () => {
    const { document } = harness();
    const item = { documentId, category: "annexes" as const, documentUse: "reference_estimate" as const };
    await expect(classifyOne({ ...item, projectId, category: "accepted_quote" })).rejects.toThrow();
    await expect(reclassifyAffaireDocuments({ projectId, documents: [{ ...item, consultationRules: true }] })).rejects.toThrow();
    expect(document.document_kind).toBe("plans");
  });

  it("keeps every successful audit and reconciles the whole dossier once despite a rejected plan", async () => {
    const { document, tables } = harness();
    const otherId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const missing = "00000000-0000-4000-8000-000000000000";
    tables.affaire_intake_documents.push({ ...document, id: otherId, file_name: "second.pdf" });
    const results = await reclassifyAffaireDocuments({ projectId, documents: [
      { documentId, category: "plans" }, { documentId: missing, category: "plans" },
      { documentId: otherId, category: "plans" },
    ] });
    expect(results).toEqual([
      { documentId, error: null }, { documentId: missing, error: "Document introuvable." },
      { documentId: otherId, error: null },
    ]);
    expect(tables.affaire_intake_events.map(event => [event.document_id, event.event_type])).toEqual([
      [documentId, "document.reclassified"], [otherId, "document.reclassified"],
    ]);
    expect(after).toHaveBeenCalledOnce();
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
    await runPlanReconciliation();
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      documents: [expect.objectContaining({ id: documentId, classification_source: "manual" }),
        expect.objectContaining({ id: otherId, classification_source: "manual" })],
    }));
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("never schedules a Drive copy for a batch still waiting for its first launch", async () => {
    const { document, tables } = harness({ brief: null, document: {
      classification_status: "awaiting_launch", document_kind: "a_classer", classification_source: null,
      classified_at: null, storage_path: null, source_provider: "google_drive", drive_file_id: "fictional-plan",
    } });
    const otherId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    tables.affaire_intake_documents.push({ ...document, id: otherId, drive_file_id: "second" });
    const results = await reclassifyAffaireDocuments({ projectId, documents: [
      { documentId, category: "plans" }, { documentId: otherId, category: "plans" },
    ] });
    expect(results).toEqual([{ documentId, error: null }, { documentId: otherId, error: null }]);
    expect(tables.affaire_intake_events).toHaveLength(2);
    expect(after).not.toHaveBeenCalled();
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
  });

  it("reads only local PDF headings as suggestions when the member chose Plans without a type", async () => {
    const { document } = harness();
    localPdf.download.mockResolvedValueOnce({ data: new Blob(["pdf"]) });
    localPdf.read.mockResolvedValueOnce({ pageCount: 2, pages: [
      { page: 1, text: "Voir la coupe en annexe", regionText: "Titre : Plan de niveau" },
      { page: 2, text: "Coupe A-A" },
    ] });
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    expect(document).toMatchObject({ document_kind: "plans", classification_source: "manual", extracted_metadata: {
      drawingView: { kind: "autre", suggestions: [{ page: 1, kind: "implantation" }, { page: 2, kind: "coupe" }] },
    } });
    expect(localPdf.read).toHaveBeenCalledTimes(1);
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("a first human classification takes a Drive plan out of waiting without reading or summarising the deposit", async () => {
    const { document, tables } = harness({ brief: null, document: { classification_status: "awaiting_launch",
      document_kind: "a_classer", classification_source: null, manually_overridden_at: null, classified_at: null,
      storage_path: null, source_provider: "google_drive", drive_file_id: "fictional-plan" } });
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    expect(document).toMatchObject({ classification_status: "classified", classification_source: "manual", document_kind: "plans" });
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
    expect(tables.affaire_briefs).toEqual([]);
    await reclassifyAffaireDocument({ projectId, documentId, category: "cctp" });
    expect(document.document_kind).toBe("cctp");
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
  });

  it.each(["document.classified", "document.classification_failed"])("copies only the selected plan after %s and a correction", async (eventType) => {
    const { tables } = harness({ brief: null, document: { document_kind: "annexes", classification_status: "ambiguous" } });
    tables.affaire_intake_uploads[0].status = "deposited";
    tables.affaire_intake_events.push(
      { project_id: projectId, document_id: documentId, event_type: eventType,
        before_payload: { classification_status: "awaiting_launch" } },
      { project_id: projectId, document_id: "manual-only", event_type: "document.reclassified",
        before_payload: { classification_status: "awaiting_launch" } },
    );
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    await runPlanReconciliation();
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledWith(expect.objectContaining({
      selectedDocumentIds: new Set([documentId]),
      documents: [expect.objectContaining({ document_kind: "plans" })],
    }));
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("confirms an unchanged plan before checking its working copy", async () => {
    const state = harness();
    const originalBrief = structuredClone(state.brief);
    await expect(reclassifyAffaireDocument({ projectId, documentId, category: "plans" })).resolves.toEqual({ ok: true });
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
    expect(state.document).toMatchObject({ classification_source: "manual", classified_by: userId, confidence: 1,
      classified_at: classifiedAt, plan_copy_generation: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" });
    expect(state.document.manually_overridden_at).toEqual(expect.any(String));
    expect(after).toHaveBeenCalledTimes(1);
    await runPlanReconciliation();
    expect(state.brief).toEqual(originalBrief);
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      documents: [expect.objectContaining({ classified_at: classifiedAt })],
    }));
    expect(state.tables.affaire_intake_events).toEqual([expect.objectContaining({ actor_user_id: userId, document_id: documentId, event_type: "document.reclassified" })]);
  });

  it.each([null, { last_generated_at: "2026-10-31T10:00:00.000Z" }])("leaves a missing or outdated brief alone when confirming a plan: %j", async (brief) => {
    const state = harness({ brief });
    const originalBriefs = structuredClone(state.tables.affaire_briefs);
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    await runPlanReconciliation();
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledTimes(1);
    expect(state.document.classified_at).toBe(classifiedAt);
    expect(state.tables.affaire_briefs).toEqual(originalBriefs);
  });

  it("repairs a missing plan copy without changing the existing brief", async () => {
    const state = harness();
    const originalBrief = structuredClone(state.brief);
    vi.mocked(syncTakeoffPlanSetFromAffaireIntake).mockResolvedValue({ syncedDocumentCount: 1, removedDocumentCount: 0 });
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    await runPlanReconciliation();
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledTimes(1);
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(state.brief).toEqual(originalBrief);
    expect(state.document.classified_at).toBe(classifiedAt);
  });

  it.each([[], ["[Sélection] Pièce 2 sur 4"]])("releases the reservation and preserves the original warning (%j)", async (...position) => {
    const issues = [AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE, ...position, "Pièce 2 sur 4"];
    const state = harness({ document: { issues } });
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    expect(state.document.issues).toEqual(["Pièce 2 sur 4"]);
  });

  it.each([
    { classification_status: "ambiguous" },
    { issues: [AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE] },
    { document_kind: "cctp" },
  ])("also defers reconciliation without generating a brief when confirming this plan: %j", async (document) => {
    const state = harness({ document });
    await reclassifyAffaireDocument({ projectId, documentId, category: "plans" });
    expect(state.document).toMatchObject({ document_kind: "plans", classification_status: "classified", classification_source: "manual" });
    expect(state.document.classified_at).not.toBe(classifiedAt);
    expect(syncTakeoffPlanSetFromAffaireIntake).not.toHaveBeenCalled();
    await runPlanReconciliation();
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledTimes(1);
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("reconciles derived data without a model call when changing a document to a different non-plan category", async () => {
    const state = harness();
    await reclassifyAffaireDocument({ projectId, documentId, category: "annexes" });
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledTimes(1);
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(state.document.classified_at).not.toBe(classifiedAt);
  });

  it("keeps the existing brief and its source links after an enrolled dossier’s category change", async () => {
    const state = harness({ active: true });
    const prior = structuredClone(state.brief);
    await reclassifyAffaireDocument({ projectId, documentId, category: "annexes" });
    expect(state.document.document_kind).toBe("annexes");
    expect(syncTakeoffPlanSetFromAffaireIntake).toHaveBeenCalledOnce();
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(state.tables.affaire_briefs).toEqual([prior]);
    expect(state.tables.affaire_intake_events.map(event => event.event_type)).not.toContain("brief.generated");
  });

  it("a deposit entering the contract while a historical edit prepares the prompt defers publication to the press", async () => {
    let stateReads = 0;
    const state = harness({ active: true, enrolled: () => ++stateReads > 1 });
    const prior = structuredClone(state.brief);
    await reclassifyAffaireDocument({ projectId, documentId, category: "annexes" });
    expect(state.document.document_kind).toBe("annexes");
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(state.brief).toEqual(prior);
  });

  it("does not confirm a document changed by a concurrent writer", async () => {
    const state = harness({ conflict: true });
    await expect(reclassifyAffaireDocument({ projectId, documentId, category: "plans" })).rejects.toThrow("Le document a changé");
    expect(state.document.classification_source).toBe("ai");
    expect(state.tables.affaire_intake_events).toEqual([]);
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("keeps the same authorization boundary for the quicker confirmation", async () => {
    const state = harness({ role: "director", owner: "99999999-9999-4999-8999-999999999999" });
    await expect(reclassifyAffaireDocument({ projectId, documentId, category: "plans" })).rejects.toThrow("Accès refusé");
    expect(state.document.classification_source).toBe("ai");
    expect(state.tables.affaire_intake_events).toEqual([]);
  });
});

it("classifies three deposits by hand, reads only the selected EML and refreshes the brief with literal evidence", async () => {
  vi.clearAllMocks();
  vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0");
  const { tables, document } = harness({ brief: null, document: {
    file_name: "Demande.eml", mime_type: "message/rfc822", document_kind: "a_classer",
    classification_status: "awaiting_launch", classification_source: null,
  } });
  const planId = "11111111-2222-4333-8444-555555555555";
  const phaseId = "22222222-2222-4333-8444-555555555555";
  const documents = tables.affaire_intake_documents;
  documents.push({ ...document, id: planId, file_name: "Plan.pdf", mime_type: "application/pdf" },
    { ...document, id: phaseId, file_name: "Phasage.pptx", mime_type: null });
  localPdf.download.mockResolvedValue({ data: null, error: null });
  const saved = await reclassifyAffaireDocuments({ projectId, documents: [
    { documentId, category: "emails" }, { documentId: planId, category: "plans" },
    { documentId: phaseId, category: "annexes", documentUse: "planning" },
  ] });
  expect(saved.map(result => result.error)).toEqual([null, null, null]);
  const run = vi.fn();
  const ai = { source: "rules_only" as const, run };
  const draft = () => ({
    project: { id: projectId, user_id: userId, tenant_id: tenantId, name: "Atelier", client_name: null, reference: null, is_archived: false },
    documents: documents.map(row => normalizeDocumentRow(row)!), uploadId, missingPieces: [], ai, requestDocumentId: documentId,
  });
  const before = await generateAffaireBriefDraft(draft());
  expect(before.sources.filter(source => source.sourceDocumentId === documentId).map(source => source.blockKey)).toEqual(["received_pieces"]);
  const others = structuredClone(documents.slice(1));
  localPdf.download.mockClear().mockResolvedValue({ data: new Blob(["Subject: Atelier\r\n\r\nPose de 12 robinets."]), error: null });
  const read = () => retryAffaireDocumentAnalysis({ projectId, documentId, ai });
  await expect(read()).resolves.toMatchObject({ preservedManualClassification: true, usedFallback: false });
  expect(document).toMatchObject({ classification_source: "manual", document_kind: "emails", classification_status: "classified",
    extracted_metadata: { contentReading: { status: "completed" } } });
  const refreshed = await generateAffaireBriefDraft({ ...draft(), previous: before, editedLots: ["Plomberie"] });
  expect(refreshed.vigilancePoints[0]).toContain("Demande client à vérifier");
  expect(refreshed.vigilancePoints[0]).toContain("12 robinets");
  expect(refreshed.sources).toContainEqual(expect.objectContaining({ sourceDocumentId: documentId, entryIndex: 0, blockKey: "vigilance_points" }));
  expect(refreshed.scope).toEqual([]);
  expect(refreshed.status).toBe("a_confirmer");
  await read();
  const again = await generateAffaireBriefDraft({ ...draft(), previous: refreshed, editedLots: refreshed.lots });
  expect(again.vigilancePoints).toEqual(refreshed.vigilancePoints);
  expect(localPdf.download).toHaveBeenCalledTimes(2);
  expect(documents.slice(1)).toEqual(others);
  expect(run).not.toHaveBeenCalled();
  expect(callStructuredAi).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
