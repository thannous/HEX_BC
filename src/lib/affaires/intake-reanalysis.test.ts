import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/affaires/intake-document-priorities", () => ({ syncAffaireIntakeDocumentPriorities: vi.fn() }));
vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn() }));
vi.mock("@/lib/affaires/intake-decisions", async (original) => ({
  ...await original<typeof import("@/lib/affaires/intake-decisions")>(),
  getIntakeAnalysisAvailability: vi.fn(async () => ({ available: true, provider: "chatgpt", message: "Ready" })),
}));

const { payerRight } = vi.hoisted(() => ({ payerRight: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc: payerRight }) }));

vi.mock("@/lib/affaires/google-drive/content", () => ({ readLinkedDriveDocument: vi.fn() }));
import { readLinkedDriveDocument } from "@/lib/affaires/google-drive/content";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { retryAffaireDocumentAnalysis } from "@/lib/affaires/intake-analysis-server";
import { buildAffaireIntakeReanalysisUpdate } from "@/lib/affaires/intake-reanalysis";
import { syncAffaireIntakeDocumentPriorities } from "@/lib/affaires/intake-document-priorities";
import { canRetryDossierDocument, type DossierDocument } from "@/lib/affaires/document-triage";
import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const tenantId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const userId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const documentId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const uploadId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const manualDate = "2026-11-09T10:00:00.000Z";
type Row = Record<string, unknown>;
let document: Row;
let lotStatus: string;
let downloadFails: boolean;
let events: Row[];
let clock: number;

function database() {
  const project = { id: projectId, tenant_id: tenantId, user_id: userId, is_archived: false };
  const lot = { id: uploadId, tenant_id: tenantId, project_id: projectId, get status() { return lotStatus; } };
  return {
    rpc: async (name: string) => {
      if (name === "read_role_policy") return { data: null, error: null };
      expect(name).toBe("intake_current_brief_active");
      return { data: false, error: null };
    },
    storage: { from: () => ({ download: async () => ({ data: downloadFails ? null : new Blob(["%PDF-fixture"]), error: null }) }) },
    from(table: string) {
      let update: Row | undefined;
      let insert: Row | undefined;
      const filters: Array<(row: Row) => boolean> = [];
      const execute = async () => {
        if (insert) { events.push(insert); return { data: null, error: null }; }
        const row = table === "estimate_projects" ? project : table === "affaire_intake_uploads" ? lot : document;
        if (!filters.every(filter => filter(row))) return { data: null, error: null };
        if (update) Object.assign(row, update, { updated_at: new Date(++clock).toISOString() });
        return { data: { ...row }, error: null };
      };
      const query = {
        select() { return query; },
        update(values: Row) { update = values; return query; },
        insert(values: Row) { insert = values; return query; },
        eq(key: string, value: unknown) { filters.push(row => row[key] === value); return query; },
        is(key: string, value: unknown) { filters.push(row => (row[key] ?? null) === value); return query; },
        or() { filters.push(row => row.classification_source !== "manual"); return query; },
        maybeSingle: execute,
        then(resolve: (result: Awaited<ReturnType<typeof execute>>) => unknown) { return execute().then(resolve); },
      };
      return query;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  payerRight.mockResolvedValue({ data: true, error: null });
  vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0");
  lotStatus = "ready";
  downloadFails = false; events = []; clock = Date.now();
  document = { id: documentId, tenant_id: tenantId, project_id: projectId, upload_id: uploadId,
    storage_path: "owned/plan.pdf", file_name: "plan.pdf", mime_type: "application/pdf", size_bytes: 12,
    upload_status: "uploaded", classification_status: "classified", document_kind: "annexes", document_priority: "secondary",
    classification_source: "manual", confidence: 1, classified_by: userId, classified_at: manualDate,
    manually_overridden_at: manualDate, issues: [], extracted_metadata: createEmptyAffaireIntakeExtractedMetadata(),
    updated_at: manualDate, deleted_at: null, deletion_token: null };
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId, tenantId, tenantRole: "admin", supabase: database() } as never);
  vi.mocked(callStructuredAi).mockResolvedValue({ data: { documentKind: "plans", confidence: 0.97, issues: [],
    extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Client fictif" } } } as never);
});

describe("first analysis of selected deposits", () => {
  beforeEach(() => {
    lotStatus = "deposited";
    Object.assign(document, { classification_status: "awaiting_launch", document_kind: "a_classer",
      classification_source: null, manually_overridden_at: null, classified_at: null, classified_by: null, confidence: 0 });
  });

  it("reserves the piece against a concurrent launch and prefills a reviewable category", async () => {
    const analyze = () => retryAffaireDocumentAnalysis({ projectId, documentId, firstAnalysis: true, position: { current: 15, total: 28 } });
    vi.mocked(callStructuredAi).mockImplementationOnce(async () => {
      expect(document.classification_status).toBe("processing");
      expect(document.issues).toEqual(["Analyse IA en cours.", "[Sélection] Pièce 15 sur 28"]);
      await expect(analyze()).rejects.toThrow(/en cours/);
      return { data: { documentKind: "plans", confidence: 0.96, issues: [],
        extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() } } as never;
    });
    await expect(analyze()).resolves.toMatchObject({ analyzed: true, usedFallback: false });
    expect(document).toMatchObject({ document_kind: "plans", classification_source: "ai",
      classification_status: "classified", manually_overridden_at: null, issues: [] });
    await expect(analyze()).rejects.toThrow(/a changé/);
    expect(callStructuredAi).toHaveBeenCalledTimes(1);
    await expect(retry()).resolves.toMatchObject({ analyzed: true });
  });

  it("keeps the original selection across an unreadable source and a successful retry", async () => {
    downloadFails = true;
    await expect(retryAffaireDocumentAnalysis({ projectId, documentId, firstAnalysis: true, position: { current: 2, total: 4 } }))
      .resolves.toMatchObject({ analyzed: false, failure: { code: "DOCUMENT_UNREADABLE" } });
    expect(document.issues).not.toContain("[Sélection] Pièce 2 sur 4");
    expect(document.classification_status).toBe("failed");
    downloadFails = false;
    await expect(retry()).resolves.toMatchObject({ analyzed: true });
    expect(document.document_kind).toBe("plans");
    expect(events).toMatchObject([
      { document_id: documentId, event_type: "document.classification_failed", before_payload: { classification_status: "awaiting_launch" } },
      { document_id: documentId, event_type: "document.classified", before_payload: { classification_status: "failed" } },
    ]);
  });

  it("classifies without a personal source when the dossier uses filename rules", async () => {
    await expect(retryAffaireDocumentAnalysis({
      projectId, documentId, firstAnalysis: true, ai: { source: "rules_only", run: vi.fn() },
    })).resolves.toMatchObject({ analyzed: true, usedFallback: false });
    expect(document).toMatchObject({ document_kind: "plans", classification_source: "heuristic" });
    expect(callStructuredAi).not.toHaveBeenCalled();
  });
});

const retry = () => retryAffaireDocumentAnalysis({ projectId, documentId });
const manualFields = () => ({ document_kind: document.document_kind, classification_source: document.classification_source,
  confidence: document.confidence, classified_by: document.classified_by, classified_at: document.classified_at,
  manually_overridden_at: document.manually_overridden_at });

describe("reanalysis preserves human classification", () => {
  it("keeps a manual schematic and previous evidence when a later analysis suggests another category", async () => {
    const notes = [{ page: 1, text: "V01 EFS" }];
    document.document_kind = "plans";
    document.extracted_metadata = { ...createEmptyAffaireIntakeExtractedMetadata(),
      drawingView: { kind: "synoptique", manual: true }, drawingNotes: notes };
    vi.mocked(callStructuredAi).mockResolvedValueOnce({ data: { documentKind: "annexes", confidence: 0.97, issues: [],
      extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() } } as never);
    await retryAffaireDocumentAnalysis({ projectId, documentId });
    expect(document).toMatchObject({ document_kind: "plans",
      extracted_metadata: { drawingView: { kind: "synoptique", manual: true }, drawingNotes: notes, drawingPartial: true } });
  });

  it("demotes a former primary DPGF in the same update and records the local correction separately", async () => {
    Object.assign(document, { classification_source: "ai", manually_overridden_at: null,
      document_kind: "dpgf", document_priority: "primary", file_name: "Lot.jpg", mime_type: "image/jpeg" });
    vi.mocked(callStructuredAi).mockResolvedValueOnce({ model: "fixture", data: {
      documentKind: "dpgf", confidence: 0.86, issues: [],
      extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), documentNature: "Proposition commerciale" },
    } } as never);
    await expect(retry()).resolves.toMatchObject({ usedFallback: false, primaryDemoted: true });
    expect(document).toMatchObject({ document_priority: "secondary", document_kind: "commercial_quote", classification_source: "heuristic" });
    expect(syncAffaireIntakeDocumentPriorities).not.toHaveBeenCalled();
    expect(events[0].after_payload).toMatchObject({ proposed_document_kind: "commercial_quote", analysis_source: "ai",
      proposal_source: "heuristic", ai: { model: "fixture" } });
  });
  it("offers retry for an uploaded manually validated document", () => {
    expect(canRetryDossierDocument({ fileName: "plan.pdf", uploadStatus: "uploaded", classificationStatus: "classified",
      detectedCategory: "annexes", classificationSource: "manual", manuallyOverriddenAt: manualDate } as DossierDocument)).toBe(true);
  });
  it("sends nothing when the caller loses the affaire after reserving the retry", async () => {
    payerRight.mockResolvedValue({ data: false, error: null });
    await expect(retry()).rejects.toThrow(/accès|modifier/);
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(manualFields().classification_source).toBe("manual");
  });
  it("preserves the manual role after analysis suggests a drawing", async () => {
    document.extracted_metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), documentUse: "planning" };
    await retry();
    expect(document.document_kind).toBe("annexes");
    expect(document.extracted_metadata).toMatchObject({ documentUse: "planning", aiCategoryProposal: { category: "plans" } });
    expect(document.issues).toEqual(expect.arrayContaining([expect.stringContaining("Planning / Phasage")]));
  });
  it("calls AI and saves its extraction without changing any manual classification field", async () => {
    const planOrigin = { source: "dalux_box", importId: uploadId, relativePath: "DCE/plan.pdf", daluxVersion: "7", declaredRevision: "B" };
    document.extracted_metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), planOrigin };
    const before = manualFields();
    await expect(retry()).resolves.toMatchObject({ analyzed: true, usedFallback: false, preservedManualClassification: true });
    expect(callStructuredAi).toHaveBeenCalledOnce();
    expect(manualFields()).toEqual(before);
    expect(document.classification_status).toBe("classified");
    expect(document.extracted_metadata).toMatchObject({ clientName: "Client fictif", planOrigin });
    expect(events[0].after_payload).toMatchObject({ document_kind: "annexes", proposed_document_kind: "plans", analysis_source: "ai" });
  });
  it("keeps a failed provider from replacing the manual classification or existing extraction", async () => {
    document.extracted_metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Client conservé" };
    const before = manualFields();
    vi.mocked(callStructuredAi).mockRejectedValue(new Error("Fixture provider unavailable"));
    await expect(retry()).resolves.toMatchObject({ usedFallback: true, preservedManualClassification: true });
    expect(manualFields()).toEqual(before);
    expect(document.classification_status).toBe("classified");
    expect(document.extracted_metadata).toMatchObject({ clientName: "Client conservé" });
  });
  it("restores the validated state when reading the file fails", async () => {
    const before = manualFields(); downloadFails = true;
    await expect(retry()).resolves.toMatchObject({ analyzed: false, usedFallback: true,
      failure: { code: "DOCUMENT_UNREADABLE", scope: "document", message: expect.stringMatching(/ne peut pas être lu/) } });
    expect(manualFields()).toEqual(before);
    expect(document.classification_status).toBe("classified");
  });
  it("does not overwrite a new manual choice committed during AI execution", async () => {
    vi.mocked(callStructuredAi).mockImplementation(async () => {
      Object.assign(document, { document_kind: "cctp", classification_status: "classified", updated_at: new Date(++clock).toISOString() });
      return { data: { documentKind: "plans", confidence: 0.9, issues: [], extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() } } as never;
    });
    await expect(retry()).rejects.toThrow(/a changé/);
    expect(document.document_kind).toBe("cctp");
    expect(document.classification_status).toBe("classified");
    expect(events).toEqual([]);
  });
  it("also permits a previously automatic validated classification, keeping its new proposal unconfirmed", async () => {
    Object.assign(document, { classification_source: "ai", manually_overridden_at: null });
    await expect(retry()).resolves.toMatchObject({ analyzed: true, preservedManualClassification: false });
    expect(document.classification_status).toBe("ambiguous");
    expect(document.document_kind).toBe("plans");
  });
  it("refuses active processing and cross-tenant documents before a provider call", async () => {
    document.classification_status = "processing"; document.updated_at = new Date().toISOString();
    await expect(retry()).rejects.toThrow(/plus disponible/);
    expect(callStructuredAi).not.toHaveBeenCalled();
    document.tenant_id = "other-tenant";
    await expect(retry()).rejects.toThrow(/introuvable/);
    expect(callStructuredAi).not.toHaveBeenCalled();
  });
});


describe("reanalysis lease preserves the validated source while AI runs", () => {
  it("does not change a validated manual classification during the provider request", async () => {
    const before = manualFields();
    vi.mocked(callStructuredAi).mockImplementation(async () => {
      expect(document.classification_status).toBe("classified");
      expect(manualFields()).toEqual(before);
      expect(canRetryDossierDocument({ fileName: "plan.pdf", uploadStatus: "uploaded", classificationStatus: "classified",
        confidence: 1, issues: document.issues, classificationUpdatedAt: document.updated_at } as DossierDocument)).toBe(false);
      return { data: { documentKind: "plans", confidence: 0.9, issues: [], extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() } } as never;
    });
    await expect(retry()).resolves.toMatchObject({ usedFallback: false });
  });
  it("retains extracted AI facts when the filename resolves an uncertain AI category", async () => {
    document.file_name = "PLAN_etage.pdf";
    vi.mocked(callStructuredAi).mockResolvedValue({ data: { documentKind: "a_classer", confidence: 0.4, issues: [],
      extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Client extrait par IA" } } } as never);
    await expect(retry()).resolves.toMatchObject({ usedFallback: false });
    expect(document.extracted_metadata).toMatchObject({ clientName: "Client extrait par IA" });
    expect(events[0].after_payload).toMatchObject({ analysis_source: "ai" });
  });
  it("refuses an active analysis marker and allows an expired reservation", async () => {
    document.issues = ["Analyse IA en cours.", "[Sélection] Pièce 5 sur 8", "Vérifier la cote."];
    document.updated_at = new Date().toISOString();
    await expect(retry()).rejects.toThrow(/en cours/);
    expect(callStructuredAi).not.toHaveBeenCalled();
    document.updated_at = manualDate;
    vi.mocked(callStructuredAi).mockImplementationOnce(async () => {
      expect(document.issues).toEqual(["Analyse IA en cours.", "Vérifier la cote."]);
      return { data: { documentKind: "plans", confidence: 0.9, issues: [], extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() } } as never;
    });
    await expect(retry()).resolves.toMatchObject({ analyzed: true });
    expect(document.issues).not.toContain("[Sélection] Pièce 5 sur 8");
  });
});


it("persists an AI category proposal separately from the protected human category", async () => {
  await retry();
  expect(document.document_kind).toBe("annexes");
  expect(document.extracted_metadata).toMatchObject({ aiCategoryProposal: {
    category: "plans", confidence: 0.97,
  } });
});

describe("Drive revision review", () => {
  const review = () => retryAffaireDocumentAnalysis({ projectId, documentId, ai: { source: "rules_only", run: vi.fn() } });
  beforeEach(() => {
    Object.assign(document, { source_provider: "google_drive", storage_path: null, drive_file_id: "plan_demo",
      drive_revision: "1", drive_connection_id: userId, document_kind: "plans" });
    vi.mocked(readLinkedDriveDocument).mockResolvedValue({
      file: { id: "plan_demo", name: "plan.pdf", version: "2", mimeType: "application/pdf" },
      bytes: Buffer.from([37, 80, 68, 70]),
    });
  });
  it.each(["manual", "heuristic"])("preserves the %s plan and working copy identity on a successful re-read", async source => {
    if (source !== "manual") Object.assign(document, { classification_source: source, manually_overridden_at: null });
    const before = manualFields();
    await expect(review()).resolves.toMatchObject({ analyzed: true, usedFallback: false });
    expect(document).toMatchObject({ ...before, classification_status: "classified", drive_revision: "2" });
    expect(document.extracted_metadata).not.toHaveProperty("aiCategoryProposal");
    expect(document.issues).toEqual(expect.arrayContaining([expect.stringContaining("Règles du dossier")]));
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(payerRight).not.toHaveBeenCalled();
  });
  it("keeps what the AI read of the same bytes, and drops it for another version", async () => {
    const text = Buffer.from("CCTP fictif");
    const sourceSha256 = createHash("sha256").update(text).digest("hex");
    const scope = { id: "a".repeat(64), receipt: "b".repeat(64), date: manualDate, lots: ["Plomberie"] };
    const facts = { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Client fictif", detectedLots: ["Ventilation"], documentNature: "CCTP",
      dceScopes: [scope] };
    vi.mocked(readLinkedDriveDocument).mockResolvedValue({
      file: { id: "plan_demo", name: "CCTP.txt", version: "2", mimeType: "text/plain" }, bytes: text,
    });
    Object.assign(document, { file_name: "CCTP.txt", mime_type: "text/plain", document_kind: "cctp" });
    const contentReading = { status: "completed", sourceSha256 };
    document.extracted_metadata = { ...facts, contentReading };
    await review();
    expect(document.extracted_metadata).toEqual({ ...facts, contentReading });
    const unread = { status: "unread", sourceSha256 };
    // Neither a failed reading nor one from before the hashes says which bytes the facts come from: the revision does.
    for (const earlier of [{ status: "failed", sourceSha256 }, { status: "failed" }, undefined]) {
      Object.assign(document, { drive_revision: "2", extracted_metadata: { ...facts, ...(earlier && { contentReading: earlier }) } });
      await review();
      expect(document.extracted_metadata).toEqual({ ...facts, contentReading: unread });
    }
    for (const earlier of [{ status: "completed", sourceSha256: "c".repeat(64) }, { status: "failed", sourceSha256 }, undefined]) {
      Object.assign(document, { drive_revision: "1", extracted_metadata: { ...facts, ...(earlier && { contentReading: earlier }) } });
      await review();
      expect(document.extracted_metadata).toEqual({ ...createEmptyAffaireIntakeExtractedMetadata(), dceScopes: [scope], contentReading: unread });
    }
  });
  it("still knows the client of an unchanged file once Drive answers again", async () => {
    document.extracted_metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Client fictif", detectedLots: ["Ventilation"] };
    vi.mocked(readLinkedDriveDocument).mockResolvedValue({
      file: { id: "plan_demo", name: "plan.pdf", version: "1", mimeType: "application/pdf" }, bytes: Buffer.from([37, 80, 68, 70]) });
    vi.mocked(readLinkedDriveDocument).mockRejectedValueOnce(new Error("offline"));
    await expect(review()).resolves.toMatchObject({ analyzed: false });
    expect(document.extracted_metadata).toMatchObject({ contentReading: { status: "failed" } });
    await expect(review()).resolves.toMatchObject({ analyzed: true });
    expect(document.extracted_metadata).toMatchObject({ clientName: "Client fictif", detectedLots: ["Ventilation"], contentReading: { status: "unread" } });
  });
  describe("a drawing or a planning whose notes come from the AI", () => {
    const seen = { page: 1, text: "V01 DN 25 EFS" };
    const pdf = async (...lines: string[]) => {
      const file = await PDFDocument.create();
      const page = file.addPage();
      lines.forEach((line, i) => page.drawText(line, { x: 40, y: 700 - 20 * i, size: 12 }));
      return Buffer.from(await file.save());
    };
    const reread = async (bytes: Buffer<ArrayBuffer>, metadata: Row, readFrom: Buffer = bytes) => {
      vi.mocked(readLinkedDriveDocument).mockResolvedValue({
        file: { id: "plan_demo", name: "plan.pdf", version: "2", mimeType: "application/pdf" }, bytes });
      const sha = (value: Buffer) => createHash("sha256").update(value).digest("hex");
      document.extracted_metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Ancien client", drawingNotes: [seen],
        contentReading: { status: "completed", sourceSha256: sha(readFrom) }, ...metadata };
      await review();
      return { extracted: document.extracted_metadata as Row, sourceSha256: sha(bytes) };
    };
    it("keeps them with their reading on the same bytes, next to what the rules read", async () => {
      const bytes = await pdf("PLAN D'IMPLANTATION", "V02 DN 32 EFS");
      const { extracted, sourceSha256 } = await reread(bytes, { drawingView: { kind: "implantation" }, drawingPartial: false });
      expect(extracted).toMatchObject({ clientName: "Ancien client", contentReading: { status: "completed", sourceSha256 },
        drawingNotes: expect.arrayContaining([seen, { page: 1, text: "V02 DN 32 EFS" }]) });
    });
    it("drops them when the plan changed, and keeps the view chosen by hand and the confirmed scales", async () => {
      const scaleSheets = { sha256: "c".repeat(64), sheets: [] };
      const { extracted, sourceSha256 } = await reread(await pdf("PLAN D'IMPLANTATION", "V02 DN 32 EFS"),
        { drawingView: { kind: "synoptique", manual: true, pages: [{ page: 4, kind: "detail" }], scaleSheets,
          inspectedPages: 4, suggestions: [{ page: 4, kind: "detail" }] } }, await pdf("indice A"));
      expect(extracted).toEqual({ ...createEmptyAffaireIntakeExtractedMetadata(), drawingPartial: false, drawingNotes: [{ page: 1, text: "V02 DN 32 EFS" }],
        drawingView: { kind: "synoptique", manual: true, pages: [{ page: 1, kind: "implantation" }], scaleSheets },
        contentReading: { status: "partial", sourceSha256 } });
    });
    it("drops them when the planning changed", async () => {
      Object.assign(document, { document_kind: "annexes", file_name: "Planning.pdf" });
      const { extracted, sourceSha256 } = await reread(await pdf("Phase 1 du 5 au 30 avril 2027"),
        { documentUse: "planning", drawingNotes: [{ page: 1, text: "Phase 1 du 3 au 14 mars 2027" }] }, await pdf("indice A"));
      expect(extracted).toEqual({ ...createEmptyAffaireIntakeExtractedMetadata(), documentUse: "planning",
        contentReading: { status: "unread", sourceSha256 } });
    });
  });
  it("keeps the previous revision and plan generation when the Drive read fails", async () => {
    Object.assign(document, { classification_source: "heuristic", manually_overridden_at: null });
    vi.mocked(readLinkedDriveDocument).mockRejectedValueOnce(new Error("offline"));
    await expect(review()).resolves.toMatchObject({ analyzed: false, usedFallback: true });
    expect(document).toMatchObject({ drive_revision: "1", classification_status: "classified", classified_at: manualDate });
  });
  it("never advances the revision when the classifier refuses the format", async () => {
    Object.assign(document, { file_name: "plan.dwg", mime_type: "image/vnd.dwg" });
    await expect(review()).resolves.toMatchObject({ usedFallback: true });
    expect(document).toMatchObject({ drive_revision: "1", classified_at: manualDate });
  });
});

it("keeps the nature that the rules read on the cover of a quote", () => {
  const extracted_metadata = createEmptyAffaireIntakeExtractedMetadata();
  const { values } = buildAffaireIntakeReanalysisUpdate({
    document: { document_kind: "a_classer", extracted_metadata }, preserveManualClassification: false, rulesApplied: true, now: manualDate,
    classification: { source: "heuristic", result: { documentKind: "commercial_quote", confidence: 0.6, issues: [],
      extractedMetadata: { ...extracted_metadata, documentNature: "Proposition commerciale", contentReading: { status: "unread" } } } },
  });
  expect(values.extracted_metadata.documentNature).toBe("Proposition commerciale");
});
