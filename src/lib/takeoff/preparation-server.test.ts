import { createHash } from "node:crypto";
import { AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE } from "@/lib/affaires/intake";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmTakeoffPreparationAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { callApiKeyStructured } from "@/lib/ai/api-key-structured-call";
import { aiCeiling, DEFAULT_AI_CEILINGS } from "@/lib/ai/request-ceilings";
import { readAiRequestOptions, resolveAiRequest } from "@/lib/ai/request-settings-server";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { getTakeoffExecutionSelection } from "@/lib/ai/chatgpt-takeoff";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { resolveTakeoffPayment, sealTakeoffPayment, takeoffSelectionFingerprint } from "@/lib/takeoff/payment-server";
import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { applyTakeoffPreparationProposal, attachTakeoffPreparationAssistanceProvenance, type TakeoffPreparationAssistance, type TakeoffPreparationProposal } from "@/lib/takeoff/preparation-assistance";
import { confirmedPreparationFixture, fictionalPlanPdf } from "@/lib/takeoff/preparation.test-utils";
import { isTakeoffHandAnalysisEnabled } from "@/lib/takeoff/feature-flags";
import { generateTakeoffPreparationAssistance } from "@/lib/takeoff/preparation-assistance-server";
import { assertConfirmedTakeoffPreparation as assertConfirmedTakeoffPreparationServer, assistTakeoffPreparation, confirmTakeoffPreparation, confirmTakeoffPreparationForHandMeasure, loadTakeoffExecutionPreview, loadTakeoffPreparation, proposeTakeoffPlanArea, readPlanAreaOffer, rankTakeoffSheets, saveTakeoffPreparation } from "@/lib/takeoff/preparation-server";
import type { PreparationRecordRow } from "@/lib/takeoff/preparation-repository";
import { toPreparationPlanSource, toPreparationIntakeSource, type PreparationPlanFile, type PreparationIntakeDocument } from "@/lib/takeoff/preparation-sources";
import { authenticatedContext, createSupabaseFake, filterValue, M3_PLAN_SET_ID, M3_PROJECT_ID, M3_TENANT_ID, M3_USER_ID, M3_VERSION_ID } from "@/lib/takeoff/metre-m3.test-utils";

vi.mock("@/lib/ai/api-key-structured-call", () => ({ callApiKeyStructured: vi.fn() }));
vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn() }));
vi.mock("@/lib/ai/request-settings-server", () => ({
  readAiRequestDefaultSource: vi.fn(async () => "chatgpt_plan"), readAiRequestOptions: vi.fn(), resolveAiRequest: vi.fn(),
}));
vi.mock("@/lib/ai/chatgpt-takeoff", () => ({ getTakeoffExecutionSelection: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", async (original) => ({
  ...await original<typeof import("@/lib/takeoff/feature-flags")>(), isTakeoffHandAnalysisEnabled: vi.fn() }));
vi.mock("@/lib/pdf/page-render-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/pdf/page-render-server")>(), renderPdfPages: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-assistance-server", () => ({ generateTakeoffPreparationAssistance: vi.fn() }));
vi.mock("@/lib/takeoff/payment-server", async (original) => ({
  ...await original<typeof import("@/lib/takeoff/payment-server")>(), resolveTakeoffPayment: vi.fn(), sealTakeoffPayment: vi.fn(),
}));

function assertConfirmedTakeoffPreparation(input: Omit<Parameters<typeof assertConfirmedTakeoffPreparationServer>[0], "level" | "provider"> & Partial<Pick<Parameters<typeof assertConfirmedTakeoffPreparationServer>[0], "level" | "provider">>) {
  return assertConfirmedTakeoffPreparationServer({ level: "B", provider: "auto", ...input });
}

function fixture() {
  let record: PreparationRecordRow | null = null;
  const metadata: Record<string, unknown> = {};
  let missingMigration = false;
  let onDownload = () => {};
  const intake: PreparationIntakeDocument[] = [];
  const content = fictionalPlanPdf("fictitious confirmed source bytes");
  const file: PreparationPlanFile = {
    id: "77777777-7777-4777-8777-777777777777", plan_set_id: M3_PLAN_SET_ID,
    file_name: "Plan fictif.pdf", file_path: `${M3_TENANT_ID}/plan.pdf`, file_size_bytes: content.length,
    file_hash: null, page_count: 1, updated_at: "2026-10-29T00:00:00Z", metadata: { revision: "A" },
  };
  const files = [file];
  const contents = new Map([[file.file_path!, content]]);
  const intakeContents = new Map<string, Buffer>();
  const user = createSupabaseFake({
    tables: {
      estimate_projects: (query) => ({ data: filterValue(query, "id") === M3_PROJECT_ID && filterValue(query, "tenant_id") === M3_TENANT_ID ? { id: M3_PROJECT_ID } : null, error: null }),
      estimate_versions: () => ({ data: { id: M3_VERSION_ID, project_id: M3_PROJECT_ID, parent_version_id: null }, error: null }),
      plan_sets: () => {
        const ids = [...new Set(files.map(({ plan_set_id }) => plan_set_id))];
        return { data: ids.map((id) => ({ id })), error: null, count: ids.length };
      },
      plan_files: (query) => {
        if (!filterValue(query, "id")) return { data: files, error: null, count: files.length };
        const scoped = filterValue(query, "tenant_id") === M3_TENANT_ID && filterValue(query, "plan_sets.tenant_id") === M3_TENANT_ID
          && filterValue(query, "plan_sets.project_id") === M3_PROJECT_ID;
        return { data: scoped ? files.find((plan) => plan.id === filterValue(query, "id")) ?? null : null, error: null };
      },
      affaire_briefs: () => ({ data: { generation_metadata: metadata, updated_at: "2026-10-29T00:00:00Z" }, error: null }),
      affaire_intake_documents: () => ({ data: intake, error: null, count: intake.length }),
      takeoff_preparations: () => ({ data: record, error: missingMigration ? { code: "42P01", message: "missing table" } : null }),
    },
    storage: {
      "plan-files": ({ paths }) => { onDownload(); return { data: new Blob([contents.get(paths[0]) ?? content]), error: null }; },
      "affaire-intake": ({ paths }) => ({ data: new Blob([Uint8Array.from(intakeContents.get(paths[0]) ?? Buffer.from(CCTP_TEXT))]), error: null }),
    },
  });
  // Lot 3's activation of one analysis per plan, read by the confirmation (not active unless a case says; « unreadable »:
  // its read fails).
  let planDispatch: boolean | "unreadable" = false;
  const server = createSupabaseFake({ rpc: { takeoff_plan_dispatch_is_active: () => planDispatch === "unreadable"
    ? { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }
    : { data: planDispatch, error: null } }, tables: {
    takeoff_preparations: (query) => {
      const expected = filterValue(query, "revision");
      if ((query.operation === "insert" && record) || (query.operation === "update" && record?.revision !== expected)) {
        return { data: null, error: query.operation === "insert" ? { code: "23505", message: "already exists" } : null };
      }
      record = query.payload as PreparationRecordRow;
      return { data: record, error: null };
    },
  } });
  const context = authenticatedContext(user) as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>>;
  vi.mocked(getAuthenticatedContext).mockResolvedValue(context);
  vi.mocked(createServiceRoleClient).mockReturnValue(server.client as never);
  const ready = confirmedPreparationFixture().preparation;
  ready.objective = "count";
  ready.processing = { level: "B", provider: "auto" };
  ready.sources = [{ ...toPreparationPlanSource(file), active: true, confirmed: true }];
  return {
    user, server, context, metadata, file, files, contents, intakeContents, ready, content, intake, getRecord: () => record,
    seedRecord: (row: PreparationRecordRow) => { record = row; },
    setPlanDispatch: (active: boolean | "unreadable") => { planDispatch = active; },
    setMissingMigration: () => { missingMigration = true; },
    onDownload: (callback: () => void) => { onDownload = callback; },
  };
}

/** What the dossier's text pieces hold by default; a row records the size of the file it names. */
const CCTP_TEXT = "CCTP fictif : lot plomberie.";
const CCTP_SIZE = Buffer.byteLength(CCTP_TEXT);
/** The upload of the dossier's pieces, and a piece's Storage key as the dossier writes it (tenant/affaire/upload/document/name). */
const DOSSIER_UPLOAD = "abababab-abab-4bab-8bab-abababababab";
const dossierKey = (documentId: string, name: string, projectId = M3_PROJECT_ID) =>
  `${M3_TENANT_ID}/${projectId}/${DOSSIER_UPLOAD}/${documentId}/${name}`;
const selection = { profileId: "alice", model: "gpt-5.4", reasoningEffort: "medium", hostId: "mac", authorizationId: "connexion-alice" } as const;
const observedFingerprint = createHash("sha256").update(JSON.stringify([selection.profileId, selection.hostId, selection.model, selection.reasoningEffort,
  selection.authorizationId])).digest("hex");
const confirmation = { projectId: M3_PROJECT_ID, expectedRevision: 1, expectedExecutionFingerprint: observedFingerprint };
const OTHER_PLAN_SET_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** A second plan set of the same affaire, with one plan of its own. */
function addOtherPlanSet(f: ReturnType<typeof fixture>) {
  const plan = { ...f.file, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", plan_set_id: OTHER_PLAN_SET_ID,
    file_name: "Plan autre jeu.pdf", file_path: `${M3_TENANT_ID}/plan-autre-jeu.pdf`, metadata: { revision: "C" } };
  f.files.push(plan);
  f.contents.set(plan.file_path, fictionalPlanPdf("plan of the other set"));
  return plan;
}

/** The page reader: each requested page prints this text, and a plan's title block gives no index. */
const pagesPrinting = (text: string): typeof renderPdfPages => async (_bytes, options) => ({
  status: "complete", pages: options.pages.map((page) => ({ page, text, textTruncated: false, regionText: "" })) }) as never;

/** What the launch dialog does when a plan set is selected: open it, save the deduced draft, confirm. */
async function confirmPlanSet(planSetId: string) {
  const opened = await loadTakeoffPreparation(M3_PROJECT_ID, planSetId);
  const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: opened.draft, expectedRevision: opened.revision });
  return confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
}

function launchPlanSet(f: ReturnType<typeof fixture>, planSetId: string, preparationRevision: number) {
  return assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, planSetId,
    preparationRevision, level: "C", provider: "chatgpt" });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getTakeoffExecutionSelection).mockResolvedValue(selection);
  vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(true);
  vi.mocked(renderPdfPages).mockImplementation(pagesPrinting("Canalisations en PVC, pose en apparent."));
});

describe("plan contour confirmation", () => {
  const preferences = { model: "gpt-5.4", reasoningEffort: "high" } as const;
  const offerId = "02100826-65ac-47eb-b44f-56f873c75bf8";
  const connection = { id: offerId, version: 3, ceilings: { ...DEFAULT_AI_CEILINGS, generationOrDocument: 123 } };
  const grant = { profileId: "plan-a", authorizationId: "account-a" };
  function request(f: ReturnType<typeof fixture>, offer: Awaited<ReturnType<typeof readPlanAreaOffer>>["offer"]) {
    return { projectId: M3_PROJECT_ID, documentId: f.file.id, label: "Bureau fictif", page: 1,
      sourceHash: createHash("sha256").update(f.content).digest("hex"), offer };
  }
  it.each(["personal_api_key", "chatgpt_plan"] as const)("only sends to the confirmed %s with its ceiling or grant", async (source) => {
    const f = fixture();
    const key = source === "personal_api_key";
    const option = { ok: true as const, preferences, message: "", models: [] };
    vi.mocked(readAiRequestOptions).mockResolvedValue({ defaultSource: source, options: key
      ? { personal_api_key: { ...option, connection } } : { chatgpt_plan: { ...option, connection: null, planOfferId: offerId } } });
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: true, source, preferences, connection: key ? connection : null, planGrant: key ? undefined : grant });
    vi.mocked(renderPdfPages).mockResolvedValue({ pages: [{ page: 1, image: { data: "fixture", mimeType: "image/png" } }] } as never);
    vi.mocked(callApiKeyStructured).mockResolvedValue({ data: { outline: null } } as never);
    vi.mocked(callStructuredAi).mockResolvedValue({ data: { outline: null } } as never);
    const { offer, label } = await readPlanAreaOffer(M3_PROJECT_ID);
    expect(renderPdfPages).not.toHaveBeenCalled();
    await expect(proposeTakeoffPlanArea(request(f, offer))).resolves.toEqual({ outline: null });
    expect(resolveAiRequest).toHaveBeenCalledWith(f.context, expect.objectContaining({ sourcePolicy: "profile" }), { source, expectedConnectionId: offerId });
    if (key) {
      expect(label).toContain("1,23 €");
      expect(callApiKeyStructured).toHaveBeenCalledWith(f.context, expect.objectContaining({
        preferences, connection, ceilingNanoUsd: aiCeiling("generationOrDocument", connection) }));
      expect(callStructuredAi).not.toHaveBeenCalled();
    } else {
      expect(callStructuredAi).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ connection: grant }), preferences);
      expect(callApiKeyStructured).not.toHaveBeenCalled();
    }
  });

  it("refuses a changed model before downloading or sending the page", async () => {
    const f = fixture();
    const download = vi.fn();
    f.onDownload(download);
    const source = "chatgpt_plan";
    vi.mocked(resolveAiRequest).mockResolvedValue({ ok: true, source, connection: null, planGrant: grant,
      preferences: { ...preferences, model: "updated-model" } });
    await expect(proposeTakeoffPlanArea(request(f, { source, preferences, expectedConnectionId: offerId }))).rejects.toThrow(/ont changé/);
    expect(download).not.toHaveBeenCalled();
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(callApiKeyStructured).not.toHaveBeenCalled();
  });
});

describe("persisted preparation server boundary", () => {
  it("carries a human confirmation of the proposed category across reloads without changing the saved draft", async () => {
    const f = fixture();
    const piece = {
      id: "piece", file_name: f.file.file_name, storage_path: "source.pdf", size_bytes: f.content.length,
      mime_type: "application/pdf", document_kind: "plans", updated_at: f.file.updated_at!,
      drawing_view: { kind: "implantation" }, classification_status: "classified", classification_source: "ai",
      manually_overridden_at: null as string | null, issues: [] as string[], plan_copy_generation: "first",
    };
    f.intake.push(piece);
    f.file.metadata = { source: "affaire-intake", intake_document_id: piece.id,
      intake_storage_path: piece.storage_path, intake_generation: "first" };
    const read = () => loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const before = await read();
    expect(before.validatedPlanIds).toEqual([]);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: before.draft, expectedRevision: before.revision });
    piece.manually_overridden_at = "2026-10-30T00:00:00Z";
    const confirmed = await read();
    expect(confirmed.validatedPlanIds).toEqual([f.file.id]);
    expect(confirmed.draft.sources[0].drawing_view).toEqual({ kind: "implantation" });
    expect(confirmed.draft).toEqual(before.draft);
    expect(confirmed.needsSave).toBe(false);
    piece.manually_overridden_at = null;
    piece.classification_source = "manual";
    expect((await read()).validatedPlanIds).toEqual([f.file.id]);
    piece.classification_status = "ambiguous";
    expect((await read()).validatedPlanIds).toEqual([]);
    piece.classification_status = "classified";
    piece.issues = [AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE];
    expect((await read()).validatedPlanIds).toEqual([]);
    piece.issues = [];
    piece.plan_copy_generation = "second";
    expect((await read()).validatedPlanIds).toEqual([]);
  });

  it("refuses a stale or inaccessible plan before reading it and rechecks the revision on return", async () => {
    const f = fixture();
    const input = { projectId: M3_PROJECT_ID, documentId: f.file.id, sourceVersion: f.ready.sources[0].source_version };
    const download = vi.fn();
    f.onDownload(download);
    await expect(rankTakeoffSheets({ ...input, sourceVersion: "0".repeat(64) })).rejects.toThrow(/changé/);
    await expect(rankTakeoffSheets({ ...input, projectId: OTHER_PLAN_SET_ID })).rejects.toThrow();
    await expect(rankTakeoffSheets({ ...input, documentId: OTHER_PLAN_SET_ID })).rejects.toThrow(/changé/);
    expect(download).not.toHaveBeenCalled();
    f.onDownload(() => { f.file.updated_at = "2026-10-29T01:00:00Z"; });
    await expect(rankTakeoffSheets(input)).rejects.toThrow(/changé/);
    expect(renderPdfPages).toHaveBeenCalledOnce();
    expect(vi.mocked(renderPdfPages).mock.calls[0][1].image).toBeUndefined();
    expect(f.getRecord()).toBeNull();
  });

  it("binds a role request to the displayed brief and sources even when the draft revision did not change", async () => {
    const f = fixture();
    const instruction = { mode: "areas" as const, text: "Atelier uniquement" };
    f.metadata.scope_instruction = instruction;
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: null, draft: {
      ...f.ready, scope: { ...f.ready.scope, instruction },
    } });
    const briefReview = { documentIds: [f.file.id], sourceFingerprint: saved.sourceFingerprint,
      briefUpdatedAt: saved.briefUpdatedAt!, instruction };
    const ask = (review = briefReview) => assistTakeoffPreparation({
      projectId: M3_PROJECT_ID, expectedRevision: saved.revision, briefReview: review,
    });
    const generate = vi.mocked(generateTakeoffPreparationAssistance);
    generate.mockClear();
    await expect(ask({ ...briefReview, briefUpdatedAt: "2026-10-28T00:00:00Z" })).rejects.toThrow("brief");
    f.metadata.scope_instruction = { ...instruction, text: "Hall uniquement" };
    await expect(ask()).rejects.toThrow("consigne");
    f.metadata.scope_instruction = instruction;
    const previous = f.file.updated_at;
    f.file.updated_at = "2026-11-02T00:00:00Z";
    await expect(ask()).rejects.toThrow("pièces");
    expect(generate).not.toHaveBeenCalled();
    f.file.updated_at = previous;
    generate.mockImplementationOnce(async () => {
      f.metadata.scope_instruction = { ...instruction, text: "Bureau" };
      return {} as TakeoffPreparationAssistance;
    });
    await expect(ask()).rejects.toThrow("consigne");
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ briefDocumentIds: [f.file.id] }));
  });

  it("binds the human perimeter to the brief, rejects a stale launch and accepts a confirmed whole sheet", async () => {
    const f = fixture();
    const previous = await confirmPlanSet(M3_PLAN_SET_ID);
    const rule = { text: "Atelier uniquement", mode: "areas" };
    f.metadata.scope_instruction = rule;
    const updated = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(updated.confirmedAt).toBeNull();
    expect(updated.draft.scope).toMatchObject({ instruction: rule, confirmed: false });
    expect(updated.readiness.blockers).toContainEqual(expect.objectContaining({ code: "scope_confirmation_required" }));
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, previous.revision!)).rejects.toThrow("consigne");
    await expect(saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: previous.draft, expectedRevision: updated.revision }))
      .rejects.toThrow("consigne");
    updated.draft.scope.confirmed = true;
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: updated.draft, expectedRevision: updated.revision });
    const whole = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    expect(whole.draft.scope.plan_areas ?? []).toEqual([]);
    saved.draft.scope.plan_areas = [{
      id: "88888888-8888-4888-8888-888888888888", document_id: f.file.id,
      source_sha256: createHash("sha256").update(f.content).digest("hex"), page: 1, mode: "include", label: "Atelier",
      outline: [{ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.1 }, { x: 0.8, y: 0.6 }],
    }];
    const bounded = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: saved.draft, expectedRevision: whole.revision });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: bounded.revision! });
    const snapshot = await launchPlanSet(f, M3_PLAN_SET_ID, confirmed.revision!);
    expect(snapshot.preparation.scope.instruction).toEqual(rule);
    f.metadata.scope_instruction = null;
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, confirmed.revision!)).rejects.toThrow("consigne");
  });

  it("rejects a brief instruction changed while checking the PDF", async () => {
    const f = fixture();
    f.onDownload(() => { f.metadata.scope_instruction = { text: "Atelier uniquement", mode: "areas" }; });
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toThrow("consigne");
    expect(f.getRecord()?.confirmed_at).toBeNull();
  });

  it.each([
    ["sources", "Confirmez la source"],
    ["objective", "Confirmez le résultat attendu."],
    ["scope", "Confirmez le périmètre et ses exclusions."],
    ["conventions", "Confirmez la méthode et les conventions applicables."],
    ["destination", "Confirmez la destination du métré et la revue avant toute application."],
  ])("refuses to seal an explicitly framed launch without confirmation of %s", async (missing, message) => {
    const f = fixture();
    const download = vi.fn();
    f.onDownload(download);
    const { draft, revision } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: {
      ...draft, objective_confirmed: missing !== "objective", scope: { ...draft.scope, confirmed: missing !== "scope" },
      sources: draft.sources.map((source) => ({ ...source, confirmed: missing !== "sources" })),
      conventions: { ...draft.conventions, confirmed: missing !== "conventions" },
      destination: { ...draft.destination, confirmed: missing !== "destination" },
    }, expectedRevision: revision });

    const selection = { ...confirmation, expectedRevision: saved.revision! };
    await expect(confirmTakeoffPreparationAction(selection)).resolves.toMatchObject({
      ok: false, error: { status: 409, message: expect.stringContaining(message) },
    });
    expect(download).not.toHaveBeenCalled();
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("keeps the confirmed page choices separate when the bytes reveal identical plans at sealing", async () => {
    const f = fixture();
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    const bytes = Buffer.from(await pdf.save());
    f.file.page_count = 2;
    f.file.file_size_bytes = bytes.length;
    f.contents.set(f.file.file_path!, bytes);
    const copy = { ...f.file, id: "88888888-8888-4888-8888-888888888888",
      file_name: "Copie du plan.pdf", file_path: `${M3_TENANT_ID}/copie.pdf` };
    f.files.push(copy);
    f.contents.set(copy.file_path, bytes);
    const { draft, revision } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: {
      ...draft, objective_confirmed: true, scope: { ...draft.scope, confirmed: true },
      sources: draft.sources.map((source) => ({ ...source, pages: [source.document_id === copy.id ? 2 : 1], confirmed: true })),
      conventions: { ...draft.conventions, confirmed: true }, destination: { ...draft.destination, confirmed: true },
    }, expectedRevision: revision });
    const selection = { ...confirmation, expectedRevision: saved.revision!, requireExplicitConfirmations: true as const };

    const discovered = await confirmTakeoffPreparation(selection);
    const hash = createHash("sha256").update(bytes).digest("hex");
    expect(discovered.confirmedAt).toBeNull();
    expect(discovered.retainedPlanFileIds).toEqual([]);
    expect(discovered.draft.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ document_id: f.file.id, active: true, pages: [1], content_hash: hash }),
      expect.objectContaining({ document_id: copy.id, active: true, pages: [2], content_hash: hash }),
    ]));
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();

    const corrected = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: discovered.revision, draft: {
      ...discovered.draft, sources: discovered.draft.sources.map((source) =>
        source.document_id === copy.id ? { ...source, active: false, confirmed: false } : source),
    } });
    const launched = await confirmTakeoffPreparation({ ...selection, expectedRevision: corrected.revision! });
    expect(launched.retainedPlanFileIds).toEqual([f.file.id]);
    expect(f.getRecord()?.confirmed_snapshot).toMatchObject({ preparation: { sources: expect.arrayContaining([
      expect.objectContaining({ document_id: f.file.id, active: true, pages: [1] }),
      expect.objectContaining({ document_id: copy.id, active: false, pages: [2] }),
    ]) } });
  });

  it("persists an accepted suggestion's provenance without keeping credentials or reference text", async () => {
    const f = fixture();
    const { ready } = f;
    ready.scope.confirmed = false;
    const sentinels = ["connexion-de-test", "jeton-de-test", "contenu-de-référence-fictif"];
    const accepted: TakeoffPreparationProposal = {
      id: "suggestion-fictive", field: "scope.levels", values: ["R+1"], status: "proposed",
      source_document_ids: [f.file.id], explanation: sentinels.join(" "),
    };
    const assistance = {
      status: "available", message: sentinels[0],
      capabilities: {
        writing: { status: "available", provider: "chatgpt", billing: "chatgpt_plan", message: sentinels[1] },
        decisions: { status: "disabled", billing: "separate_api", model: "modèle-fictif", message: "" },
      },
      proposals: [accepted], questions: [],
      provenance: { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID, revision: null, source_fingerprint: "sources-fictives",
        preparation_fingerprint: "préparation-fictive", generated_at: "2026-10-29T00:00:00Z", provider: "chatgpt",
        model: "modèle-fictif", prompt_version: "v1", token_count: 7 },
      decisions: { status: "unavailable", message: sentinels[2], document_classifications: [], ordered_question_ids: [],
        next_action: null, request_fingerprint: null, model: null, usage: null },
    } satisfies TakeoffPreparationAssistance;
    const draft = attachTakeoffPreparationAssistanceProvenance(applyTakeoffPreparationProposal(ready, accepted), assistance, accepted.id);
    draft.scope.confirmed = true;
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    const saved = f.getRecord()?.draft;
    await confirmTakeoffPreparation(confirmation);
    const snapshot = f.getRecord()?.confirmed_snapshot;
    const expected = { scope: { levels: ["R+1"] }, assistance: { accepted_proposal_ids: [accepted.id] } };
    expect(saved).toMatchObject(expected);
    expect(snapshot).toMatchObject({ preparation: expected });
    for (const sentinel of sentinels) expect(JSON.stringify({ saved, snapshot })).not.toContain(sentinel);
  });

  it("requires a new click when the ChatGPT model changes after the recap", async () => {
    const f = fixture();
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    vi.mocked(getTakeoffExecutionSelection).mockResolvedValue({ ...selection, model: "gpt-5.5" });
    await expect(confirmTakeoffPreparation(confirmation)).rejects.toMatchObject({ status: 409 });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // The recap names the connection too: a reconnection with the same settings is another subscription to confirm.
  it("requires a new click when the ChatGPT connection changes after the recap, its settings unchanged", async () => {
    const f = fixture();
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    const recap = await loadTakeoffExecutionPreview();
    vi.mocked(getTakeoffExecutionSelection).mockResolvedValue({ ...selection, authorizationId: "connexion-alice-2" });
    await expect(confirmTakeoffPreparation({ ...confirmation, expectedExecutionFingerprint: recap.fingerprint }))
      .rejects.toMatchObject({ status: 409, code: "TAKEOFF_CHATGPT_SELECTION_CHANGED" });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // A key's mandate is recorded by the confirmation that names it, never by one refused on what the recap showed.
  it("records a key's mandate only with the confirmation that pins it", async () => {
    const f = fixture();
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    const key = { source: "personal_api_key", profileId: "mandat-fictif", authorizationId: "mandat-fictif", hostId: "urn:uuid:mac",
      model: "personal_api_key", reasoningEffort: null } as const;
    const payment = { selection: key, preferences: { model: "gpt-6.1-sol", reasoningEffort: "medium" as const },
      apiMandate: { model: "gpt-6.1-sol", reasoningEffort: "medium" as const, connectionId: "f3000000-0000-4000-8000-000000000001",
        connectionVersion: 1, hostId: key.hostId, maxTokens: 400_000, maxNanoUsd: 25_000_000_000 } };
    vi.mocked(resolveTakeoffPayment).mockResolvedValue(payment);
    const paymentChoice = { source: "personal_api_key", model: "gpt-6.1-sol", effort: "medium",
      expectedConnectionId: payment.apiMandate.connectionId, expectedMaxCostCents: 2500 } as const;
    await expect(confirmTakeoffPreparation({ ...confirmation, paymentChoice })).rejects.toMatchObject({
      status: 409, code: "TAKEOFF_PAYMENT_SETTINGS_CHANGED" });
    expect(sealTakeoffPayment).not.toHaveBeenCalled();
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();

    vi.mocked(sealTakeoffPayment).mockImplementationOnce(async () => { expect(f.getRecord()?.confirmed_snapshot).toBeNull(); });
    await expect(confirmTakeoffPreparation({ ...confirmation, paymentChoice, expectedExecutionFingerprint: takeoffSelectionFingerprint(key) }))
      .resolves.toMatchObject({ revision: 2 });
    expect(sealTakeoffPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ projectId: M3_PROJECT_ID, userId: M3_USER_ID }),
      payment, f.server.client);
    expect(f.getRecord()?.confirmed_snapshot).toMatchObject({ execution_selection: key });
  });

  it.each(["planning", "methodology", "reference_estimate"])("keeps the %s annex out of takeoff preparation", async document_use => {
    const f = fixture();
    const id = "99999999-9999-4999-8999-999999999999";
    const annex = { id, file_name: "Contexte.txt", upload_id: DOSSIER_UPLOAD, storage_path: dossierKey(id, "Contexte.txt"),
      document_kind: "annexes", mime_type: "text/plain", size_bytes: CCTP_SIZE, updated_at: "2026-11-20T00:00:00Z", document_use };
    f.intake.push(annex);
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(draft.sources.map(source => source.document_id)).toEqual([f.file.id]);
  });

  it("reopens selection for a plan and CCTP added before the first save", async () => {
    const f = fixture();
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    f.files.push({ ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan B.pdf" });
    f.intake.push({ id: "99999999-9999-4999-8999-999999999999", file_name: "CCTP.txt",
      upload_id: DOSSIER_UPLOAD, storage_path: dossierKey("99999999-9999-4999-8999-999999999999", "CCTP.txt"), document_kind: "cctp", mime_type: "text/plain", size_bytes: CCTP_SIZE, updated_at: "2026-11-20T00:00:00Z" });
    await expect(saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null })).rejects.toMatchObject({ status: 409 });
    expect(f.getRecord()).toBeNull();
    const refreshed = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(refreshed.draft.sources.filter(({ active }) => active).map(({ document_name }) => document_name))
      .toEqual(expect.arrayContaining(["Plan fictif.pdf", "Plan B.pdf", "CCTP.txt"]));
  });

  it.each(["cctp", "dpgf"])("treats an attachment reclassified as %s as a new dossier piece", async (kind) => {
    const f = fixture();
    const attachment = { id: "99999999-9999-4999-8999-999999999999", file_name: "Pièce jointe.txt", upload_id: DOSSIER_UPLOAD,
      storage_path: dossierKey("99999999-9999-4999-8999-999999999999", "piece.txt"),
      document_kind: "other", mime_type: "text/plain", size_bytes: CCTP_SIZE, updated_at: "2026-11-20T00:00:00Z" };
    f.intake.push(attachment);
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(draft.sources.find(({ document_id }) => document_id === attachment.id)).toMatchObject({ kind: "other", active: false });
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    const launch = { context: f.context, projectId: M3_PROJECT_ID, planSetId: M3_PLAN_SET_ID,
      preparationRevision: confirmed.revision!, level: "C", provider: "chatgpt" } as const;
    await expect(assertConfirmedTakeoffPreparation(launch)).resolves.toBeTruthy();
    attachment.document_kind = kind;
    await expect(assertConfirmedTakeoffPreparation(launch)).rejects.toMatchObject({ status: 409 });
    await expect(saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: confirmed.draft, expectedRevision: confirmed.revision }))
      .rejects.toMatchObject({ status: 409 });
    const reloaded = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(reloaded.draft.sources.find(({ document_id }) => document_id === attachment.id)).toMatchObject({ kind, active: true });
    expect(reloaded.changedSourceIds).toContain(attachment.id);
    expect(reloaded.confirmedAt).toBeNull();
  });

  it.each(["cctp", "dpgf"])("includes an attachment of an old draft reclassified as %s on its first opening", async (kind) => {
    const f = fixture();
    const attachment = { id: "99999999-9999-4999-8999-999999999999", file_name: "Pièce jointe.txt", upload_id: DOSSIER_UPLOAD,
      storage_path: dossierKey("99999999-9999-4999-8999-999999999999", "piece.txt"),
      document_kind: "other", mime_type: "text/plain", size_bytes: CCTP_SIZE, updated_at: "2026-11-20T00:00:00Z" };
    f.intake.push(attachment);
    // A draft as the previous application saved it: no dossier provenance, the attachment left out.
    const legacy = { ...f.ready, sources: [...f.ready.sources, { ...toPreparationIntakeSource(attachment), active: false }] };
    f.seedRecord({ revision: 1, draft: JSON.parse(JSON.stringify(legacy)), confirmed_at: null, confirmed_by: null, confirmed_snapshot: null });
    attachment.document_kind = kind;
    const opened = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(opened.draft.sources.find(({ document_id }) => document_id === attachment.id)).toMatchObject({ kind, active: true });
    expect(opened.changedSourceIds).toContain(attachment.id);
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: opened.draft, expectedRevision: opened.revision });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    const snapshot = await assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, planSetId: M3_PLAN_SET_ID,
      preparationRevision: confirmed.revision!, level: "C", provider: "chatgpt" });
    expect(snapshot.preparation.sources.find(({ document_id }) => document_id === attachment.id)).toMatchObject({ kind, active: true });
  });

  it.each(["Coupe A.pdf", "Plan du toit.pdf"])("rechecks the outline of a previously skipped plan when relaunching another — %s", async (name) => {
    const f = fixture();
    const other = { ...f.file, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", file_name: name, file_path: `${M3_TENANT_ID}/other.pdf` };
    f.files.push(other);
    const hash = "a".repeat(64);
    f.ready.sources[0].content_hash = "b".repeat(64);
    f.ready.sources.push({ ...toPreparationPlanSource(other), active: false, selected_in_plan_set: true, confirmed: false });
    f.ready.scope.plan_areas = [{ id: "88888888-8888-4888-8888-888888888888", document_id: other.id, source_sha256: hash,
      page: 1, mode: "include", label: "Atelier", outline: [{ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.1 }, { x: 0.8, y: 0.6 }] }];
    const timestamp = "2026-10-29T00:00:00.000Z";
    const saved = createTakeoffPreparationSnapshot({ preparation: f.ready, confirmedBy: M3_USER_ID, confirmedAt: timestamp, revision: 2 });
    f.seedRecord({ revision: 2, draft: saved.preparation, confirmed_at: timestamp, confirmed_by: M3_USER_ID, confirmed_snapshot: saved });
    const restored = structuredClone(saved);
    const candidate = restored.preparation.sources[1];
    delete candidate.selected_in_plan_set;
    Object.assign(candidate, { active: true, confirmed: true, content_hash: hash });
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn().mockResolvedValue({ data: restored, error: null }) } as never);
    const result = await assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, preparationRevision: 2,
      planReading: true, planSetId: M3_PLAN_SET_ID });
    expect(result.preparation.sources[0]).toEqual(saved.preparation.sources[0]);
    expect(result.preparation.sources[1]).toEqual(name.startsWith("Coupe") ? saved.preparation.sources[1] : candidate);
  });

  it("reads the historic upload format before adapting it to a dossier", async () => {
    const f = fixture();
    const hash = "a".repeat(64);
    const upload = { ...f.ready.sources[0], document_id: `upload:${hash}`, document_name: "Plan téléversé.pdf",
      source_version: hash, plan_set_id: null, file_path: null, pages: [3], page_count: 4 };
    f.ready.sources = [upload];
    f.ready.scope = { ...f.ready.scope, inclusions: [], zones: ["Ouest"] };
    const timestamp = "2026-10-29T00:00:00.000Z";
    const snapshot = createTakeoffPreparationSnapshot({
      preparation: f.ready, confirmedBy: M3_USER_ID, confirmedAt: timestamp, revision: 2,
    });
    const legacyDraft = JSON.parse(JSON.stringify(snapshot.preparation));
    f.seedRecord({ revision: 2, draft: legacyDraft, confirmed_at: timestamp, confirmed_by: M3_USER_ID,
      confirmed_snapshot: JSON.parse(JSON.stringify(snapshot)) });
    delete legacyDraft.processing;
    f.seedRecord({ revision: 3, draft: legacyDraft, confirmed_at: null, confirmed_by: null, confirmed_snapshot: null });
    expect((await loadTakeoffPreparation(M3_PROJECT_ID)).draft.processing).toEqual({ level: null, provider: "auto" });
    const adapted = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(adapted.confirmedAt).toBeNull();
    expect(adapted.draft.scope).toEqual(f.ready.scope);
    expect(adapted.draft.sources.find(({ document_id }) => document_id === upload.document_id)).toMatchObject({ active: true, pages: [3] });
    expect(adapted.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_unavailable", source_document_id: upload.document_id }));
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: adapted.draft, expectedRevision: adapted.revision });
    expect(saved.draft.sources.find(({ document_id }) => document_id === upload.document_id)).toMatchObject({ active: true, pages: [3] });
    await expect(confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! })).rejects.toMatchObject({
      readiness: { can_launch: false },
    });
  });

  it("keeps a declared index when the title-block text is only a finish description", async () => {
    const f = fixture();
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    vi.mocked(renderPdfPages).mockResolvedValue({ pages: [{ regionText: "Revêtement de sol" }] } as never);
    const confirmed = await confirmTakeoffPreparation(confirmation);
    expect(confirmed.draft.sources[0].revision).toBe("A");
    expect(f.getRecord()?.confirmed_snapshot).toBeTruthy();
  });

  it("keeps the operator's index and asks before applying a title block that reads another one", async () => {
    const f = fixture();
    f.file.metadata = {};
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    draft.sources[0].revision = "A";
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    vi.mocked(renderPdfPages).mockResolvedValue({ pages: [{ regionText: "Indice : B" }] } as never);
    const pending = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    expect(pending.confirmedAt).toBeNull();
    expect(pending.draft.sources[0]).toMatchObject({ revision: "A", plan_identity: expect.objectContaining({ revision: "B" }) });
    expect(pending.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_revision_mismatch", source_document_id: f.file.id }));
    pending.draft.sources[0].revision_reading_settled = "B";
    const kept = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: pending.draft, expectedRevision: pending.revision });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: kept.revision! });
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources[0].revision).toBe("A");
  });

  it("keeps the title block's index once the member chose it, on the next confirmation of the same bytes", async () => {
    const f = fixture();
    f.file.metadata = {};
    f.file.file_name = "P-101 rev A.pdf";
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(draft.sources[0].revision).toBe("A");
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    vi.mocked(renderPdfPages).mockResolvedValue({ pages: [{ regionText: "Indice : B" }] } as never);
    const pending = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    expect(pending.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_revision_mismatch" }));
    Object.assign(pending.draft.sources[0], { revision: "B", revision_reading_settled: "B" });
    const chosen = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: pending.draft, expectedRevision: pending.revision });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: chosen.revision! });
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources[0].revision).toBe("B");
  });

  it("compares only candidate revisions on opening, without saving, even if upload hashes agree", async () => {
    const f = fixture();
    f.file.file_name = "Réseau RDC - Indice A.pdf";
    f.file.file_hash = "1".repeat(64);
    const b = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "RESEAU RDC - rev B.pdf",
      file_path: `${M3_TENANT_ID}/plan-b.pdf`, metadata: { revision: "B" } };
    const distinct = { ...b, id: "99999999-9999-4999-8999-999999999999", file_name: "Réseau R+1 - Indice B.pdf",
      file_path: `${M3_TENANT_ID}/etage.pdf` };
    f.files.push(b, distinct);
    f.contents.set(b.file_path, fictionalPlanPdf("other revision"));
    addOtherPlanSet(f).file_name = "Réseau RDC - Indice C.pdf";
    const opened = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(opened.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_revision_conflict" }));
    expect(opened.draft.sources.filter(s => s.content_hash).map(s => s.document_id)).toEqual([f.file.id, b.id]);
    expect(f.getRecord()).toBeNull();
    f.contents.set(b.file_path, f.content);
    // Same bytes under the same index are copies. Different indices still
    // require the operator to resolve incompatible reading choices.
    b.metadata.revision = "A";
    b.file_name = "RESEAU RDC - rev A.pdf";
    const copies = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(copies.readiness.blockers.map(b => b.code)).not.toContain("source_revision_conflict");
    expect(copies.draft.sources[0].content_hash).toBe(copies.draft.sources[1].content_hash);
  });

  it.each(["A", "B", null])("checks both versions for a named relaunch of B (changed bytes: %s)", async changed => {
    const f = fixture();
    f.file.file_name = "Distribution rev A.pdf";
    const b = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Distribution rev B.pdf",
      file_path: `${M3_TENANT_ID}/plan-b.pdf`, metadata: { revision: "B" } };
    f.files.push(b);
    f.contents.set(b.file_path, fictionalPlanPdf("second revision"));
    // A separate unresolved pair outside this selection must neither hide A
    // from the verification nor expand the relaunch to the other drawing.
    const c = { ...f.file, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", file_name: "Etage rev A.pdf",
      file_path: `${M3_TENANT_ID}/etage-a.pdf` };
    const d = { ...b, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", file_name: "Etage rev B.pdf",
      file_path: `${M3_TENANT_ID}/etage-b.pdf` };
    f.files.push(c, d);
    f.contents.set(c.file_path, fictionalPlanPdf("upper floor"));
    f.contents.set(d.file_path, fictionalPlanPdf("upper floor updated"));
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const [left, right] = draft.sources;
    draft.plan_revision_decisions = [{ left: { document_id: left.document_id, content_hash: left.content_hash! },
      right: { document_id: right.document_id, content_hash: right.content_hash! }, choice: "right" }];
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    if (changed) f.contents.set(changed === "A" ? f.file.file_path : b.file_path, fictionalPlanPdf("new bytes"));
    const request = { ...confirmation, planFileIds: [b.id] };
    const before = f.user.storageCalls.length;
    const result = await confirmTakeoffPreparation(request);
    expect(new Set(f.user.storageCalls.slice(before).flatMap(call => call.paths))).toEqual(new Set([f.file.file_path, b.file_path]));
    if (changed) {
      expect(result.retainedPlanFileIds).toEqual([]);
      expect(result.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_revision_conflict" }));
      expect(f.getRecord()?.confirmed_snapshot).toBeNull();
    } else {
      expect(result.retainedPlanFileIds).toEqual([b.id]);
      expect(result.draft.sources[0].alternate_of).toBe(b.id);
      expect((await confirmTakeoffPreparation(request)).revision).toBe(result.revision);
    }
  });

  it("refuses launch when the discarded revision's bytes change after confirmation", async () => {
    const f = fixture();
    f.file.file_name = "Distribution rev A.pdf";
    const alternative = { ...f.file, id: "88888888-8888-4888-8888-888888888888",
      file_name: "Distribution rev B.pdf", file_path: `${M3_TENANT_ID}/plan-b.pdf`, metadata: { revision: "B" } };
    f.files.push(alternative);
    f.contents.set(alternative.file_path, fictionalPlanPdf("second revision"));
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    const unresolved = await confirmTakeoffPreparation(confirmation);
    const [left, right] = unresolved.draft.sources;
    unresolved.draft.plan_revision_decisions = [{
      left: { document_id: left.document_id, content_hash: left.content_hash! },
      right: { document_id: right.document_id, content_hash: right.content_hash! }, choice: "left",
    }];
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: unresolved.draft, expectedRevision: unresolved.revision });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    const launch = { context: f.context, projectId: M3_PROJECT_ID, planSetId: M3_PLAN_SET_ID,
      preparationRevision: confirmed.revision!, level: "C", provider: "chatgpt" } as const;
    expect(confirmed.draft.sources.filter(({ active }) => active)).toHaveLength(1);
    await expect(assertConfirmedTakeoffPreparation(launch)).resolves.toMatchObject({ preparation_revision: confirmed.revision });
    f.contents.set(alternative.file_path, fictionalPlanPdf("replacement bytes"));
    await expect(assertConfirmedTakeoffPreparation(launch)).rejects.toMatchObject({ status: 409 });
  });

  it("confirms and admits once a plan that left the dossier is removed from the preparation", async () => {
    const f = fixture();
    const second = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan second.pdf", file_path: `${M3_TENANT_ID}/plan-second.pdf` };
    f.files.push(second);
    f.contents.set(second.file_path, fictionalPlanPdf("second plan bytes"));
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    f.files.splice(f.files.indexOf(second), 1);
    const reopened = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(reopened.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_unavailable", source_document_id: second.id }));
    const removed = { ...reopened.draft, sources: reopened.draft.sources.filter(({ document_id }) => document_id !== second.id) };
    const resaved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: removed, expectedRevision: saved.revision });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: resaved.revision! });
    expect(confirmed.confirmedAt).not.toBeNull();
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, planSetId: M3_PLAN_SET_ID,
      preparationRevision: confirmed.revision!, level: "C", provider: "chatgpt" })).resolves.toBeTruthy();
  });

  it("refuses launch when a deduplicated identical copy later differs", async () => {
    const f = fixture();
    const copy = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan fictif copie.pdf", file_path: `${M3_TENANT_ID}/plan-copie.pdf` };
    f.files.push(copy);
    f.contents.set(copy.file_path, f.content);
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: {
      ...draft, objective_confirmed: true, scope: { ...draft.scope, confirmed: true },
      sources: draft.sources.map((source) => ({ ...source, confirmed: true })),
      conventions: { ...draft.conventions, confirmed: true }, destination: { ...draft.destination, confirmed: true },
    }, expectedRevision: null });
    const confirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    expect(confirmed.draft.sources.filter(({ active }) => active)).toHaveLength(1);
    expect(confirmed.draft.sources.filter(({ alternate_of }) => alternate_of)).toHaveLength(1);
    const launch = { context: f.context, projectId: M3_PROJECT_ID, planSetId: M3_PLAN_SET_ID,
      preparationRevision: confirmed.revision!, level: "C", provider: "chatgpt" } as const;
    await expect(assertConfirmedTakeoffPreparation(launch)).resolves.toBeTruthy();
    const alternate = confirmed.draft.sources.find(({ alternate_of }) => alternate_of)!;
    f.contents.set(alternate.file_path!, fictionalPlanPdf("different bytes"));
    await expect(assertConfirmedTakeoffPreparation(launch)).rejects.toMatchObject({ status: 409 });
  });

  it("admits another plan set after a copy was set aside in the former one, and re-reads that copy on return", async () => {
    const f = fixture();
    const copy = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan fictif copie.pdf", file_path: `${M3_TENANT_ID}/plan-copie.pdf` };
    f.files.push(copy);
    f.contents.set(copy.file_path, f.content);
    const other = addOtherPlanSet(f);
    const first = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(first.draft.sources.find(({ document_id }) => document_id === copy.id)).toMatchObject({ active: false, alternate_of: f.file.id });
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, first.revision!)).resolves.toBeTruthy();

    const switched = await confirmPlanSet(OTHER_PLAN_SET_ID);
    expect(switched.confirmedAt).not.toBeNull();
    expect(switched.draft.sources.filter(({ active, kind }) => active && kind === "plan").map(({ document_id }) => document_id)).toEqual([other.id]);
    // The former set keeps what it set aside, so that coming back to it restores the member's selection.
    expect(switched.draft.sources.find(({ document_id }) => document_id === copy.id)).toMatchObject({ active: false, alternate_of: f.file.id });
    await expect(launchPlanSet(f, OTHER_PLAN_SET_ID, switched.revision!)).resolves.toMatchObject({ preparation_revision: switched.revision });

    const back = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(back.draft.sources.filter(({ active, kind }) => active && kind === "plan").map(({ document_id }) => document_id)).toEqual([f.file.id]);
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, back.revision!)).resolves.toMatchObject({ preparation_revision: back.revision });
    f.contents.set(copy.file_path, fictionalPlanPdf("different bytes"));
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, back.revision!)).rejects.toMatchObject({ status: 409 });
  });

  it("admits another plan set after a revision was discarded in the former one, and asks again on return", async () => {
    const f = fixture();
    f.file.file_name = "Distribution rev A.pdf";
    const alternative = { ...f.file, id: "88888888-8888-4888-8888-888888888888",
      file_name: "Distribution rev B.pdf", file_path: `${M3_TENANT_ID}/plan-b.pdf`, metadata: { revision: "B" } };
    f.files.push(alternative);
    f.contents.set(alternative.file_path, fictionalPlanPdf("second revision"));
    const other = addOtherPlanSet(f);
    const unresolved = await confirmPlanSet(M3_PLAN_SET_ID);
    const [left, right] = unresolved.draft.sources.filter(({ plan_set_id }) => plan_set_id === M3_PLAN_SET_ID);
    unresolved.draft.plan_revision_decisions = [{
      left: { document_id: left.document_id, content_hash: left.content_hash! },
      right: { document_id: right.document_id, content_hash: right.content_hash! }, choice: "left",
    }];
    const chosen = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: unresolved.draft, expectedRevision: unresolved.revision });
    const first = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: chosen.revision! });
    expect(first.draft.sources.find(({ document_id }) => document_id === alternative.id)).toMatchObject({ active: false, alternate_of: f.file.id });
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, first.revision!)).resolves.toBeTruthy();

    const switched = await confirmPlanSet(OTHER_PLAN_SET_ID);
    expect(switched.confirmedAt).not.toBeNull();
    expect(switched.draft.sources.filter(({ active, kind }) => active && kind === "plan").map(({ document_id }) => document_id)).toEqual([other.id]);
    await expect(launchPlanSet(f, OTHER_PLAN_SET_ID, switched.revision!)).resolves.toMatchObject({ preparation_revision: switched.revision });
    // The discarded revision is no longer part of what this launch measures.
    f.contents.set(alternative.file_path, fictionalPlanPdf("replacement bytes"));
    await expect(launchPlanSet(f, OTHER_PLAN_SET_ID, switched.revision!)).resolves.toMatchObject({ preparation_revision: switched.revision });

    // Back on the former set, both revisions are candidates again: nothing is left out unseen.
    const back = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(back.confirmedAt).toBeNull();
    expect(back.readiness.blockers).toContainEqual(expect.objectContaining({ code: "source_revision_conflict" }));
    const [retained, discarded] = back.draft.sources.filter(({ plan_set_id }) => plan_set_id === M3_PLAN_SET_ID);
    expect(discarded).toMatchObject({ document_id: alternative.id, active: true });
    back.draft.plan_revision_decisions = [{
      left: { document_id: retained.document_id, content_hash: retained.content_hash! },
      right: { document_id: discarded.document_id, content_hash: discarded.content_hash! }, choice: "left",
    }];
    const rechosen = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: back.draft, expectedRevision: back.revision });
    const reconfirmed = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: rechosen.revision! });
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, reconfirmed.revision!)).resolves.toMatchObject({ preparation_revision: reconfirmed.revision });
    f.contents.set(alternative.file_path, fictionalPlanPdf("third bytes"));
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, reconfirmed.revision!)).rejects.toMatchObject({ status: 409 });
  });

  it("autosaves incomplete values, survives reload, and uses a tenant/project compare-and-swap", async () => {
    const f = fixture();
    const draft = createEmptyTakeoffPreparation();
    draft.scope.levels = ["R+1"];
    draft.scope.exclusions = ["RDC"];
    draft.conventions.purchase = { deductions: "aucune", waste_percent: null, rounding: "", packaging: "" };
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    const reloaded = await loadTakeoffPreparation(M3_PROJECT_ID);
    expect(saved.revision).toBe(1);
    expect(reloaded.draft.scope).toEqual(draft.scope);
    expect(reloaded.draft.conventions.purchase?.waste_percent).toBeNull();
    expect(reloaded.confirmedAt).toBeNull();
    await expect(saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null })).rejects.toMatchObject({ status: 409 });
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: 1 });
    expect(filterValue(f.server.queries.at(-1)!, "tenant_id")).toBe(M3_TENANT_ID);
    expect(filterValue(f.server.queries.at(-1)!, "project_id")).toBe(M3_PROJECT_ID);
    expect(filterValue(f.server.queries.at(-1)!, "revision")).toBe(1);
    expect(f.user.writesTo("takeoff_preparations")).toEqual([]);
  });

  it("hashes actual bytes at confirmation and requires that exact confirmed revision for launch", async () => {
    const f = fixture();
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    const confirmed = await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 });
    expect(confirmed.revision).toBe(2);
    expect((await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 2 })).revision).toBe(2);
    expect((await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 })).revision).toBe(2);
    expect(confirmed.confirmedBy).toBe(M3_USER_ID);
    expect(confirmed.draft.sources[0].content_hash).toBe(createHash("sha256").update(f.content).digest("hex"));
    const snapshot = await assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, planSetId: M3_PLAN_SET_ID, preparationRevision: 2 });
    expect(snapshot.preparation.scope.exclusions).toEqual(["Variantes non retenues"]);
    expect(snapshot.preparation_revision).toBe(2);
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, preparationRevision: 1 })).rejects.toMatchObject({ status: 409 });
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: confirmed.draft, expectedRevision: 2 });
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, preparationRevision: 3 })).rejects.toMatchObject({ status: 409 });
  });

  it("never confirms a geometric measure without dimensions or calibration", async () => {
    const f = fixture();
    f.ready.objective = "measure_length";
    f.ready.conventions.unit = "m";
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    await expect(confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 })).rejects.toMatchObject({ readiness: { can_launch: false } });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
    expect(f.server.writesTo("takeoff_preparations")).toHaveLength(1);
  });

  it("rejects mismatched snapshot confirmation provenance before launch", async () => {
    const f = fixture();
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 });
    f.getRecord()!.confirmed_at = "2026-10-28T00:00:00+00:00";
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, preparationRevision: 2 })).rejects.toMatchObject({ status: 409 });
  });

  it("reopens changed sources on reload and rejects source changes both during confirmation and before launch", async () => {
    const f = fixture();
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    f.onDownload(() => { f.file.updated_at = "2026-10-29T01:00:00Z"; });
    await expect(confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 })).rejects.toMatchObject({ status: 409 });
    expect(f.server.writesTo("takeoff_preparations")).toHaveLength(1);
    const state = await loadTakeoffPreparation(M3_PROJECT_ID);
    expect(state.changedSourceIds).toEqual([f.file.id]);
    expect(state.draft.sources[0].confirmed).toBe(false);
    expect(state.draft.scope).toEqual(f.ready.scope);
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, preparationRevision: 1 })).rejects.toMatchObject({ status: 409 });
  });

  it("binds the actual selected plan set", async () => {
    const f = fixture();
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 });
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID, planSetId: "different-set", preparationRevision: 2 })).rejects.toMatchObject({ status: 409 });
  });

  it.each(["valid", "stale", "wrong size"])("confirme le repérage sur le PDF et les dimensions d’origine (%s)", async scenario => {
    const f = fixture();
    const projectId = M3_PROJECT_ID;
    const sha256 = createHash("sha256").update(f.content).digest("hex");
    f.ready.sources[0].reviewed_views = [{ page: 1, kind: "mixte" }];
    f.ready.sources[0].view_scales = { sha256: scenario === "stale" ? "b".repeat(64) : sha256, sheets: [{
      reading: "combined", page: 1, width: scenario === "wrong size" ? 22 : 20, height: 20,
      zones: [0, 10].map(x => ({ bounds: { x0: x, x1: x + 9, y0: 0, y1: 20 }, ratio: 25, include: false })),
    }] };
    await saveTakeoffPreparation({ projectId, draft: f.ready, expectedRevision: null });
    const result = confirmTakeoffPreparation({ projectId, expectedRevision: 1 });
    if (scenario !== "valid") {
      await expect(result).rejects.toMatchObject({ status: 409 });
      expect(f.getRecord()?.confirmed_snapshot).toBeNull();
      return;
    }
    await result;
    expect(f.getRecord()?.confirmed_snapshot).toMatchObject({
      preparation: { sources: [{ content_hash: sha256, view_scales: f.ready.sources[0].view_scales }] },
    });
  });

  it("refuses a second tab's scale change on the first tab's saved revision", async () => {
    const f = fixture();
    const projectId = M3_PROJECT_ID;
    await saveTakeoffPreparation({ projectId, draft: f.ready, expectedRevision: null });
    const first = await loadTakeoffPreparation(projectId);
    const other = await loadTakeoffPreparation(projectId);
    const sha256 = createHash("sha256").update(f.content).digest("hex");
    const save = (tab: typeof first, denominator: number) => {
      tab.draft.sources[0].sheet_scales = { sha256, pages: [{ page: 1, denominator, basis: "confirmed" }] };
      return saveTakeoffPreparation({ projectId, draft: tab.draft, expectedRevision: tab.revision });
    };
    await save(first, 50);
    await expect(save(other, 100)).rejects.toMatchObject({ status: 409 });
    expect((await loadTakeoffPreparation(projectId)).draft.sources[0].sheet_scales?.pages[0].denominator).toBe(50);
  });

  it("refuses to confirm a retained ratio from other PDF bytes under the same file identity", async () => {
    const f = fixture();
    const projectId = M3_PROJECT_ID;
    f.ready.sources[0].sheet_scales = { sha256: "b".repeat(64), pages: [{ page: 1, denominator: 50, basis: "confirmed" }] };
    await saveTakeoffPreparation({ projectId, draft: f.ready, expectedRevision: null });
    await expect(confirmTakeoffPreparation({ projectId, expectedRevision: 1 })).rejects.toMatchObject({
      status: 409, message: expect.stringContaining("échelles"),
    });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
    expect(f.getRecord()?.revision).toBe(1);
  });

  it("rejects a forged upload hash or a read-only actor before persistence", async () => {
    const f = fixture();
    const draft = structuredClone(f.ready);
    draft.sources[0] = { ...draft.sources[0], document_id: `upload:${"a".repeat(64)}`, source_version: "b".repeat(64), plan_set_id: null, file_path: null };
    await expect(saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null })).rejects.toMatchObject({ status: 409 });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ ...f.context, tenantRole: "viewer" });
    await expect(saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null })).rejects.toMatchObject({ status: 403 });
    expect(f.server.queries).toEqual([]);
  });

  it("reports an unapplied migration without returning a launchable fallback", async () => {
    const f = fixture();
    f.setMissingMigration();
    await expect(loadTakeoffPreparation(M3_PROJECT_ID)).rejects.toMatchObject({ status: 503, message: expect.stringContaining("mise à jour de la base") });
    expect(f.server.queries).toEqual([]);
  });

  it("rejects unsupported contextual pieces before confirmation or launch", async () => {
    const f = fixture();
    const document: PreparationIntakeDocument = {
      id: "99999999-9999-4999-8999-999999999999", file_name: "Prescriptions.docx",
      upload_id: DOSSIER_UPLOAD, storage_path: dossierKey("99999999-9999-4999-8999-999999999999", "prescriptions.docx"), size_bytes: 100,
      mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      document_kind: "cctp", updated_at: "2026-10-29T00:00:00Z",
    };
    f.intake.push(document);
    f.ready.sources.push({ ...toPreparationIntakeSource(document), active: true, confirmed: true, revision: "A" });
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    await expect(confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 })).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TYPE_INVALID" });
    expect(f.user.storageCalls).toEqual([]);
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("persists processing choices and reopens confirmation only after an explicit settings edit", async () => {
    const f = fixture();
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    const confirmed = await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 });
    expect((await loadTakeoffPreparation(M3_PROJECT_ID)).draft.processing).toEqual({ level: "B", provider: "auto" });
    const changed = structuredClone(confirmed.draft);
    changed.processing = { level: "C", provider: "chatgpt" };
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: changed, expectedRevision: 2 });
    expect(saved.revision).toBe(3);
    expect(saved.confirmedAt).toBeNull();
    expect(saved.draft.scope).toEqual(confirmed.draft.scope);
    const reconfirmed = await confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 3 });
    expect(reconfirmed.revision).toBe(4);
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID,
      planSetId: M3_PLAN_SET_ID, preparationRevision: 4, level: "B", provider: "auto" })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("réglages de traitement") });
    await expect(assertConfirmedTakeoffPreparation({ context: f.context, projectId: M3_PROJECT_ID,
      planSetId: M3_PLAN_SET_ID, preparationRevision: 4, level: "C", provider: "chatgpt" })).resolves.toMatchObject({ preparation: { processing: { level: "C", provider: "chatgpt" } } });
  });
});

/** A CCTP of the dossier with the given bytes: a dossier preparation retains it by default. */
function addReference(f: ReturnType<typeof fixture>, input: { name: string; mime: string; bytes: Buffer; kind?: "cctp" | "dpgf" }) {
  const document: PreparationIntakeDocument = {
    id: `99999999-9999-4999-8999-${String(f.intake.length).padStart(12, "0")}`, file_name: input.name,
    upload_id: DOSSIER_UPLOAD, storage_path: dossierKey(`99999999-9999-4999-8999-${String(f.intake.length).padStart(12, "0")}`, input.name),
    size_bytes: input.bytes.byteLength, mime_type: input.mime,
    document_kind: input.kind ?? "cctp", updated_at: "2026-11-21T00:00:00Z",
  };
  f.intake.push(document);
  f.intakeContents.set(document.storage_path!, input.bytes);
  return document;
}

async function pdfOfPages(count: number) {
  const pdf = await PDFDocument.create();
  for (let page = 0; page < count; page += 1) pdf.addPage([20, 20]);
  return Buffer.from(await pdf.save());
}

// Written before the shared sealing (lot 2, before the automatic start is activated): a confirmation hashed a
// reference's bytes without reading them as the worker does, so the worker refused, after the launch, what was confirmed.
describe("« Confirmer sans lancer », to measure plans by hand", () => {
  /** The plan set's deduced preparation, answered in full and saved, as the page confirms it. */
  async function answeredPlanSet() {
    const { draft, revision } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    return saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: {
      ...draft, objective_confirmed: true, scope: { ...draft.scope, confirmed: true },
      sources: draft.sources.map((source) => ({ ...source, confirmed: true })),
      conventions: { ...draft.conventions, confirmed: true }, destination: { ...draft.destination, confirmed: true },
    }, expectedRevision: revision });
  }

  it("seals the plans' bytes without any subscription, payment or launch; a launch confirms it again with its own", async () => {
    const f = fixture();
    const saved = await answeredPlanSet();
    const confirmed = await confirmTakeoffPreparationForHandMeasure({ projectId: M3_PROJECT_ID, expectedRevision: saved.revision! });
    expect(confirmed.retainedPlanFileIds).toEqual([f.file.id]);
    const sealed = f.getRecord()?.confirmed_snapshot as Record<string, unknown>;
    expect(sealed).toMatchObject({ preparation: { sources: [expect.objectContaining({ document_id: f.file.id, active: true,
      content_hash: createHash("sha256").update(f.content).digest("hex") })] } });
    expect(sealed).not.toHaveProperty("execution_selection");
    expect(getTakeoffExecutionSelection).not.toHaveBeenCalled();
    expect(resolveTakeoffPayment).not.toHaveBeenCalled();
    expect(sealTakeoffPayment).not.toHaveBeenCalled();
    // Read as confirmed for the hand only: the panel's launch confirms it again.
    await expect(loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID)).resolves.toMatchObject({
      confirmedAt: expect.any(String), confirmedWithoutExecution: true });
    // The same confirmation again changes nothing.
    await confirmTakeoffPreparationForHandMeasure({ projectId: M3_PROJECT_ID, expectedRevision: confirmed.revision! });
    expect(f.getRecord()?.revision).toBe(confirmed.revision);

    const launched = await confirmTakeoffPreparation({ ...confirmation, expectedRevision: confirmed.revision!,
      requireExplicitConfirmations: true });
    expect(launched.revision).toBe(confirmed.revision! + 1);
    expect(f.getRecord()?.confirmed_snapshot).toMatchObject({ execution_selection: expect.objectContaining({
      authorizationId: selection.authorizationId }) });
    const reloaded = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(reloaded.confirmedWithoutExecution).toBe(false);
  });

  it("is refused without the company's flag, and writes nothing", async () => {
    const f = fixture();
    const saved = await answeredPlanSet();
    vi.mocked(isTakeoffHandAnalysisEnabled).mockResolvedValue(false);
    await expect(confirmTakeoffPreparationForHandMeasure({ projectId: M3_PROJECT_ID, expectedRevision: saved.revision! }))
      .rejects.toMatchObject({ status: 403, code: "TAKEOFF_HAND_ANALYSIS_DISABLED" });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });
});

describe("the sealing of a member's confirmation", () => {
  it("tells the member a CCTP of more than 200 selected pages, though under 20 MB, and confirms nothing", async () => {
    const f = fixture();
    const cctp = addReference(f, { name: "CCTP lot plomberie.pdf", mime: "application/pdf", bytes: await pdfOfPages(201) });
    expect(cctp.size_bytes).toBeLessThan(20 * 1024 * 1024);
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: expect.stringContaining("« CCTP lot plomberie.pdf »") });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("tells the member a corrupt PDF reference the worker could not open, and confirms nothing", async () => {
    const f = fixture();
    addReference(f, { name: "CCTP abîmé.pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4 fichier tronque") });
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_PDF_CORRUPTED",
      message: expect.stringContaining("« CCTP abîmé.pdf »") });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("tells the member a workbook the worker could not read, and confirms nothing", async () => {
    const f = fixture();
    addReference(f, { name: "Nomenclature CCTP.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      bytes: Buffer.from("ceci n'est pas un classeur") });
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TYPE_INVALID",
      message: expect.stringContaining("« Nomenclature CCTP.xlsx »") });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("tells the member which row of a CSV reference opens a quote it never closes, and confirms nothing", async () => {
    const f = fixture();
    addReference(f, { name: "Nomenclature CCTP.csv", mime: "text/csv", bytes: Buffer.from('Matiere;Pose\n"laiton;visser\ncuivre;braser') });
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TYPE_INVALID",
      message: "La pièce « Nomenclature CCTP.csv » contient un guillemet non refermé (à partir de la ligne 2). Corrigez-la et déposez-la de nouveau, ou retirez-la des pièces retenues." });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // M653-02: no reading receives the DPGF, so a member's confirmation does not hold it to what a reading attaches. A
  // DPGF of 201 pages, and one in a format no reading reads, are confirmed beside a CCTP that fills the 200 pages: they
  // stay sources of the preparation, their bytes digested.
  it("confirms a DPGF beside a CCTP of 200 pages, outside the bounds and formats of a reading", async () => {
    const f = fixture();
    addReference(f, { name: "CCTP lot plomberie.pdf", mime: "application/pdf", bytes: await pdfOfPages(200) });
    addReference(f, { name: "DPGF.pdf", kind: "dpgf", mime: "application/pdf", bytes: await pdfOfPages(201) });
    addReference(f, { name: "DPGF variante.ods", kind: "dpgf", mime: "application/vnd.oasis.opendocument.spreadsheet",
      bytes: Buffer.from("classeur fictif") });
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources.filter((source) => source.kind === "dpgf")
      .map(({ document_name, active, content_hash }) => [document_name, active, /^[a-f0-9]{64}$/u.test(content_hash ?? "")]))
      .toEqual([["DPGF.pdf", true, true], ["DPGF variante.ods", true, true]]);
  });

  // The pieces no reading receives are still downloaded for their digest: they keep a bound of their own, of the values
  // of the references' (20 pieces, 20 MB stored), checked from the rows before any download.
  it("confirms 20 DPGF beside 20 CCTP: the pieces no reading receives take nothing of the references' bound", async () => {
    const f = fixture();
    for (let index = 1; index <= 20; index += 1) {
      const rank = String(index).padStart(2, "0");
      addReference(f, { name: `CCTP ${rank}.txt`, mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
      addReference(f, { name: `DPGF ${rank}.csv`, kind: "dpgf", mime: "text/csv", bytes: Buffer.from("Tube;12;ml") });
    }
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources.filter((source) => source.active && source.kind !== "plan" && source.content_hash)).toHaveLength(40);
  });

  it("names the DPGF past the 20 pieces a preparation keeps beside its references, before any download", async () => {
    const f = fixture();
    for (let index = 1; index <= 21; index += 1) {
      addReference(f, { name: `DPGF ${String(index).padStart(2, "0")}.csv`, kind: "dpgf", mime: "text/csv", bytes: Buffer.from("Tube;12;ml") });
    }
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: expect.stringContaining("« DPGF 21.csv »") });
    expect(f.user.storageCalls.filter((call) => call.bucket === "affaire-intake")).toEqual([]);
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("names the DPGF whose stored size takes the kept pieces past 20 MB, before any download", async () => {
    const f = fixture();
    for (const name of ["DPGF marché.csv", "DPGF variante.csv"]) {
      addReference(f, { name, kind: "dpgf", mime: "text/csv", bytes: Buffer.from("Tube;12;ml") }).size_bytes = 11 * 1024 * 1024;
    }
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: expect.stringContaining("« DPGF variante.csv »") });
    expect(f.user.storageCalls.filter((call) => call.bucket === "affaire-intake")).toEqual([]);
  });

  it("confirms the references the worker reads: a PDF of 200 selected pages and a text", async () => {
    const f = fixture();
    addReference(f, { name: "CCTP lot plomberie.pdf", mime: "application/pdf", bytes: await pdfOfPages(200) });
    addReference(f, { name: "CCTP.txt", mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources.filter((source) => source.active).map((source) => source.document_name).sort())
      .toEqual(["CCTP lot plomberie.pdf", "CCTP.txt", "Plan fictif.pdf"]);
  });

  // M653-02: a reading receives of a CCTP its text of prescription. A scan has none, and a CCTP may hold only planned
  // quantities: the reading rule attaches nothing of either, and neither stops the member, who keeps the piece retained.
  it.each([
    ["a scanned CCTP, without any text", ""],
    ["a CCTP whose every passage carries a quantity", "Prévoir 120 m de tube PVC."],
  ])("confirms a preparation that retains %s", async (_label, printed) => {
    const f = fixture();
    vi.mocked(renderPdfPages).mockImplementation(pagesPrinting(printed));
    addReference(f, { name: "CCTP numérisé.pdf", mime: "application/pdf", bytes: await pdfOfPages(3) });
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources.filter((source) => source.kind === "cctp")
      .map(({ document_name, active, content_hash }) => [document_name, active, /^[a-f0-9]{64}$/u.test(content_hash ?? "")]))
      .toEqual([["CCTP numérisé.pdf", true, true]]);
  });

  // TI-779: the member's command that follows tells, as an automatic start does, what the reading receives of each CCTP:
  // the confirmation records it in its snapshot, the counts only, never a withheld passage.
  it("records in its snapshot a scanned CCTP with its reason and how many passages of a CCTP with figures are withheld", async () => {
    const f = fixture();
    vi.mocked(renderPdfPages).mockImplementation(pagesPrinting(""));
    const scan = addReference(f, { name: "CCTP numérisé.pdf", mime: "application/pdf", bytes: await pdfOfPages(2) });
    const prescriptionThenQuantity = "Canalisations en PVC, pose en apparent sur colliers.\nPrévoir 120 m de tube PVC en vide sanitaire.";
    const figures = addReference(f, { name: "CCTP chiffré.txt", mime: "text/plain", bytes: Buffer.from(prescriptionThenQuantity) });
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    const stored = f.getRecord()?.confirmed_snapshot;
    expect(stored).toMatchObject({ reference_coverage: {
      references_omitted: [{ id: scan.id, name: "CCTP numérisé.pdf", reason: "no_text" }],
      references_withheld: [{ id: figures.id, name: "CCTP chiffré.txt", passages: 1 }],
    } });
    expect(JSON.stringify(stored)).not.toContain("120 m");
    // The scan stays a retained source of the member's preparation, and the snapshot passes the launch gate as recorded.
    expect(confirmed.draft.sources.filter((source) => source.kind === "cctp").map(({ document_name, active }) => [document_name, active]))
      .toEqual([["CCTP numérisé.pdf", true], ["CCTP chiffré.txt", true]]);
    await expect(launchPlanSet(f, M3_PLAN_SET_ID, confirmed.revision!)).resolves.toMatchObject({
      reference_coverage: (stored as { reference_coverage: unknown }).reference_coverage });
  });

  it("records no coverage of the CCTP when the reading receives every one whole", async () => {
    const f = fixture();
    addReference(f, { name: "CCTP.txt", mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
    await confirmPlanSet(M3_PLAN_SET_ID);
    expect(f.getRecord()?.confirmed_snapshot).toBeTruthy();
    expect(f.getRecord()?.confirmed_snapshot).not.toHaveProperty("reference_coverage");
  });

  // The review serves a plan's locations and its original PDF only for a source the preparation attested.
  it("attests every piece whose bytes it read, a dossier preparation's included", async () => {
    const f = fixture();
    addReference(f, { name: "CCTP.txt", mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    const snapshot = await launchPlanSet(f, M3_PLAN_SET_ID, confirmed.revision!);
    expect(snapshot.preparation.provenance).toBeDefined();
    expect(snapshot.preparation.sources.filter((source) => source.active)
      .map(({ document_name, confirmed: attested, content_hash }) => ({ document_name, attested, hashed: Boolean(content_hash) })))
      .toEqual([{ document_name: "Plan fictif.pdf", attested: true, hashed: true }, { document_name: "CCTP.txt", attested: true, hashed: true }]);
  });

  // The worker reads a plan without its title block: a page the renderer cannot draw leaves the index unread, as the
  // automatic start seals it, and never refuses a plan the analysis can read.
  it("confirms a plan whose title block cannot be rendered, its index left to the dossier", async () => {
    const f = fixture();
    vi.mocked(renderPdfPages).mockRejectedValue(new Error("rendu impossible"));
    const confirmed = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.draft.sources.find((source) => source.document_id === f.file.id)).toMatchObject({ plan_identity: null, revision: "A" });
    vi.mocked(renderPdfPages).mockResolvedValue({ status: "failed", pageCount: null, pages: [] } as never);
    const again = await confirmPlanSet(M3_PLAN_SET_ID);
    expect(again.draft.sources.find((source) => source.document_id === f.file.id)).toMatchObject({ plan_identity: null, revision: "A" });
  });

  // The sealing's attestation must never stand in for the member's own
  // confirmation of a source in a preparation that does not come from the dossier.
  it("never confirms a member's preparation whose source they have not confirmed, though the server read its bytes", async () => {
    const f = fixture();
    f.ready.sources = f.ready.sources.map((source) => ({ ...source, confirmed: false }));
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    await expect(confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 }))
      .rejects.toMatchObject({ name: "TakeoffPreparationNotReadyError" });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // The worker opens every plan with pdf-lib and fails a plan it cannot open.
  it("tells the member a dossier plan the worker could not open, and confirms nothing", async () => {
    const f = fixture();
    f.contents.set(f.file.file_path, Buffer.from("%PDF-1.4 plan tronque"));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_PDF_CORRUPTED",
      message: expect.stringContaining("« Plan fictif.pdf »") });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // The worker never opens a version the revision choices set aside (it only compares
  // its bytes), so a version it could not open stops a confirmation only once it is retained.
  it("lets the member set aside a version the worker could not open, and stops on it only when it is retained", async () => {
    const f = fixture();
    f.file.file_name = "Distribution rev A.pdf";
    const broken = { ...f.file, id: "88888888-8888-4888-8888-888888888888",
      file_name: "Distribution rev B.pdf", file_path: `${M3_TENANT_ID}/plan-b.pdf`, metadata: { revision: "B" } };
    f.files.push(broken);
    f.contents.set(broken.file_path, Buffer.from("%PDF-1.4 plan tronque"));
    broken.file_size_bytes = f.contents.get(broken.file_path)!.byteLength;
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    // Two versions to choose between: the member is asked, nothing is confirmed, both are read and digested.
    const unresolved = await confirmTakeoffPreparation(confirmation);
    expect(unresolved.confirmedAt).toBeNull();
    const choose = async (keep: string, from: Pick<typeof unresolved, "draft" | "revision">) => {
      const left = from.draft.sources.find((source) => source.document_id === f.file.id)!;
      const right = from.draft.sources.find((source) => source.document_id === broken.id)!;
      from.draft.plan_revision_decisions = [{ left: { document_id: left.document_id, content_hash: left.content_hash! },
        right: { document_id: right.document_id, content_hash: right.content_hash! }, choice: keep === f.file.id ? "left" : "right" }];
      const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: from.draft, expectedRevision: from.revision });
      return confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    };
    const kept = await choose(f.file.id, structuredClone(unresolved));
    expect(kept.confirmedAt).not.toBeNull();
    expect(kept.draft.sources.filter(({ active }) => active).map(({ document_id }) => document_id)).toEqual([f.file.id]);
    const reopened = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    await expect(choose(broken.id, structuredClone(reopened))).rejects.toMatchObject({ status: 422, code: "TAKEOFF_PDF_CORRUPTED",
      message: expect.stringContaining("« Distribution rev B.pdf »") });
  });

  // An identical copy set aside gives its pages to the plan kept, which the worker reads
  // with every page so merged.
  it("tells the member a page an identical copy set aside gives to the plan kept, when the file lacks it", async () => {
    const f = fixture();
    f.file.page_count = null;
    const copy = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan fictif copie.pdf", file_path: `${M3_TENANT_ID}/plan-copie.pdf` };
    f.files.push(copy);
    f.contents.set(copy.file_path, f.content);
    const { draft } = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    draft.sources = draft.sources.map((source) => source.kind !== "plan" ? source
      : { ...source, pages: source.document_id === f.file.id ? [1] : [2] });
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: null });
    await expect(confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! })).rejects.toMatchObject({
      status: 422, message: expect.stringContaining("« Plan fictif.pdf »") });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // A plan confirmed without any count in the dossier: its confirmed source keeps the dossier's count, none, and the count
  // the sealing made on its bytes beside it (`sealed_page_count`, the last page of a hand measure on it). A launch refuses
  // a confirmed plan whose `page_count` is not the dossier's (private.enforce_takeoff_job_preparation,
  // TAKEOFF_PREPARATION_SOURCE_STALE, read as « Accès refusé. »).
  it("keeps the dossier's count, none, in the confirmed source of a plan the dossier counts no pages for, and the sealed count beside it", async () => {
    const f = fixture();
    f.file.page_count = null;
    f.contents.set(f.file.file_path, await pdfOfPages(2));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    await confirmPlanSet(M3_PLAN_SET_ID);
    const snapshot = f.getRecord()?.confirmed_snapshot as { preparation: { sources: Array<{ document_id: string; page_count: number | null; sealed_page_count?: number }> } };
    const source = snapshot.preparation.sources.find((entry) => entry.document_id === f.file.id);
    expect(source).toMatchObject({ page_count: null, sealed_page_count: 2 });
  });

  // A count a draft carries is never the sealing's: the confirmation writes its own.
  it("records the count the sealing made, never the one a saved draft carries", async () => {
    const f = fixture();
    f.file.page_count = null;
    f.contents.set(f.file.file_path, await pdfOfPages(2));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    const opened = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const draft = { ...opened.draft, sources: opened.draft.sources.map((source) => ({ ...source, sealed_page_count: 40 })) };
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft, expectedRevision: opened.revision });
    await confirmTakeoffPreparation({ ...confirmation, expectedRevision: saved.revision! });
    const snapshot = f.getRecord()?.confirmed_snapshot as { preparation: { sources: Array<{ document_id: string; sealed_page_count?: number }> } };
    expect(snapshot.preparation.sources.find((entry) => entry.document_id === f.file.id)?.sealed_page_count).toBe(2);
    expect(snapshot.preparation.sources.filter((entry) => entry.document_id !== f.file.id && entry.sealed_page_count !== undefined))
      .toEqual([]);
  });

  // A count the dossier already records is the one kept.
  it("keeps the count the dossier records for a plan in the confirmed source", async () => {
    const f = fixture();
    await confirmPlanSet(M3_PLAN_SET_ID);
    const snapshot = f.getRecord()?.confirmed_snapshot as { preparation: { sources: Array<{ document_id: string; page_count: number | null }> } };
    expect(snapshot.preparation.sources.find((source) => source.document_id === f.file.id)?.page_count).toBe(f.file.page_count);
  });

  // A page count the dossier does not know leaves the readiness unable to see it; the worker refuses the page.
  it("tells the member a plan page selection the file does not have, and confirms nothing", async () => {
    const f = fixture();
    f.file.page_count = null;
    f.ready.sources = [{ ...toPreparationPlanSource(f.file), active: true, confirmed: true, pages: [2] }];
    await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: f.ready, expectedRevision: null });
    await expect(confirmTakeoffPreparation({ projectId: M3_PROJECT_ID, expectedRevision: 1 })).rejects.toMatchObject({ status: 422,
      message: expect.stringContaining("« Plan fictif.pdf »") });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // A piece's row belongs to the affaire; its Storage object must be the one the dossier wrote for it in that affaire.
  it("never reads a reference whose Storage key is another affaire's object, and names it", async () => {
    const f = fixture();
    const cctp = addReference(f, { name: "CCTP.txt", mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
    const foreign = dossierKey(cctp.id, "CCTP.txt", "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd");
    f.intakeContents.set(foreign, Buffer.from(CCTP_TEXT));
    cctp.storage_path = foreign;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("« CCTP.txt »") });
    expect(f.user.storageCalls.filter((call) => call.paths[0] === foreign)).toEqual([]);
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // The worker refuses plans past its page budget, counted on their real pages: the dossier's copies record none.
  it("refuses, naming them, retained plans whose real pages pass the analysis's budget, though their count is unknown", async () => {
    const f = fixture();
    f.file.page_count = null;
    f.contents.set(f.file.file_path, await pdfOfPages(101));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    const second = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan étage.pdf", file_path: `${M3_TENANT_ID}/plan-etage.pdf` };
    f.files.push(second);
    f.contents.set(second.file_path, Buffer.concat([await pdfOfPages(101), Buffer.from("\n% etage\n")]));
    second.file_size_bytes = f.contents.get(second.file_path)!.byteLength;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: expect.stringMatching(/« Plan fictif\.pdf ».*« Plan étage\.pdf »|« Plan étage\.pdf ».*« Plan fictif\.pdf »/) });
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  // Budget fix round: once one analysis per plan is active, each plan is read by its own job: the page limit is each plan's.
  it("confirms plans whose real pages pass the budget only together once each plan is read alone, and names a plan past it", async () => {
    const f = fixture();
    f.setPlanDispatch(true);
    f.file.page_count = null;
    f.contents.set(f.file.file_path, await pdfOfPages(101));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    const second = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan étage.pdf", file_path: `${M3_TENANT_ID}/plan-etage.pdf` };
    f.files.push(second);
    f.contents.set(second.file_path, Buffer.concat([await pdfOfPages(101), Buffer.from("\n% etage\n")]));
    second.file_size_bytes = f.contents.get(second.file_path)!.byteLength;
    await confirmPlanSet(M3_PLAN_SET_ID);
    expect(f.getRecord()?.confirmed_snapshot).not.toBeNull();

    const g = fixture();
    g.setPlanDispatch(true);
    g.file.page_count = null;
    g.contents.set(g.file.file_path, await pdfOfPages(201));
    g.file.file_size_bytes = g.contents.get(g.file.file_path)!.byteLength;
    const small = { ...g.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan étage.pdf", file_path: `${M3_TENANT_ID}/plan-etage.pdf` };
    g.files.push(small);
    g.contents.set(small.file_path, Buffer.concat([await pdfOfPages(20), Buffer.from("\n% etage\n")]));
    small.file_size_bytes = g.contents.get(small.file_path)!.byteLength;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: "Le plan « Plan fictif.pdf » dépasse les limites d’une analyse. Retirez-le des pièces retenues ou réduisez-le avant de confirmer." });
    expect(g.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("seals only the named manual plan while keeping an unselected 201-page plan available in the options", async () => {
    const f = fixture();
    const extra = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan long.pdf",
      file_path: `${M3_TENANT_ID}/plan-long.pdf`, page_count: null };
    const bytes = await pdfOfPages(201);
    extra.file_size_bytes = bytes.byteLength;
    f.files.push(extra);
    f.contents.set(extra.file_path, bytes);
    const opened = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    const saved = await saveTakeoffPreparation({ projectId: M3_PROJECT_ID, draft: opened.draft, expectedRevision: opened.revision });
    const choose = (id: string, revision: number) => confirmTakeoffPreparation({
      ...confirmation, expectedRevision: revision, planFileIds: [id],
    });
    const confirmed = await choose(f.file.id, saved.revision!);
    const snapshot = await launchPlanSet(f, M3_PLAN_SET_ID, confirmed.revision!);
    expect(snapshot.preparation.sources.filter(s => s.kind === "plan" && s.active).map(s => s.document_id)).toEqual([f.file.id]);
    expect(f.user.storageCalls.some(call => call.paths.includes(extra.file_path))).toBe(false);
    const options = await loadTakeoffPreparation(M3_PROJECT_ID, M3_PLAN_SET_ID);
    expect(options.draft.sources.filter(s => s.active).map(s => s.document_id)).toContain(extra.id);
    await expect(choose(extra.id, confirmed.revision!)).rejects.toMatchObject({ code: "TAKEOFF_FILE_TOO_LARGE" });
  });

  // Budget closing round: the activation is read only when it can change the outcome (plans past the limit together),
  // and a read that fails keeps today's rule: a released confirmation gains no read and no refusal.
  it("reads the activation of one analysis per plan only for plans past the page limit together", async () => {
    const f = fixture();
    f.setPlanDispatch("unreadable");
    await confirmPlanSet(M3_PLAN_SET_ID);
    expect(f.getRecord()?.confirmed_snapshot).not.toBeNull();
    expect(f.server.rpcCalls.map((call) => call.fn)).not.toContain("takeoff_plan_dispatch_is_active");
  });

  it("refuses as before plans past the page limit together when the activation cannot be read", async () => {
    const f = fixture();
    f.setPlanDispatch("unreadable");
    f.file.page_count = null;
    f.contents.set(f.file.file_path, await pdfOfPages(101));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    const second = { ...f.file, id: "88888888-8888-4888-8888-888888888888", file_name: "Plan étage.pdf", file_path: `${M3_TENANT_ID}/plan-etage.pdf` };
    f.files.push(second);
    f.contents.set(second.file_path, Buffer.concat([await pdfOfPages(101), Buffer.from("\n% etage\n")]));
    second.file_size_bytes = f.contents.get(second.file_path)!.byteLength;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: expect.stringMatching(/^Les plans .* dépassent ensemble les limites d’une analyse\./) });
    expect(f.server.rpcCalls.map((call) => call.fn)).toContain("takeoff_plan_dispatch_is_active");
    expect(f.getRecord()?.confirmed_snapshot).toBeNull();
  });

  it("refuses, naming it, a single retained plan whose real pages pass the analysis's budget", async () => {
    const f = fixture();
    f.file.page_count = null;
    f.contents.set(f.file.file_path, await pdfOfPages(201));
    f.file.file_size_bytes = f.contents.get(f.file.file_path)!.byteLength;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: "Le plan « Plan fictif.pdf » dépasse les limites d’une analyse. Retirez-le des pièces retenues ou réduisez-le avant de confirmer." });
  });

  it("names the references past the analysis's 20 pieces when it refuses them", async () => {
    const f = fixture();
    for (let index = 1; index <= 21; index += 1) {
      addReference(f, { name: `Pièce ${String(index).padStart(2, "0")}.txt`, mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
    }
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 422, code: "TAKEOFF_FILE_TOO_LARGE",
      message: expect.stringContaining("« Pièce 21.txt »") });
    expect(f.user.storageCalls.filter((call) => call.bucket === "affaire-intake")).toEqual([]);
  });

  it("never downloads a reference whose stored file is not the size its row records", async () => {
    const f = fixture();
    const cctp = addReference(f, { name: "CCTP.txt", mime: "text/plain", bytes: Buffer.from(CCTP_TEXT) });
    cctp.size_bytes += 1;
    await expect(confirmPlanSet(M3_PLAN_SET_ID)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("« CCTP.txt »") });
    expect(f.user.storageCalls.filter((call) => call.method === "download" && call.paths[0] === cctp.storage_path)).toEqual([]);
  });
});
