import { computeEstimateV3Breakdown, projectEstimateV3Snapshot } from "./engine-v3";
import { v3Line, v3Params } from "./engine-v3/oracle.fixtures";
import { loadEstimateV3DocumentSource } from "./v3-document-server";
import { togglePreliminary } from "./preliminary";
import { DEFAULT_ESTIMATE_PDF_LAYOUT, ESTIMATE_PDF_PRESETS, requestedEstimatePdfLayout } from "./pdf-layout";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./v3-document-server", () => ({ loadEstimateV3DocumentSource: vi.fn() }));

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn().mockResolvedValue(Buffer.from("logo-binary")),
}));

vi.mock("@react-pdf/renderer", () => ({
  Defs: "Defs", Svg: "svg", LinearGradient: "linearGradient", Rect: "rect", Stop: "stop",
  Document: "Document",
  Page: "Page",
  Text: "Text",
  View: "View",
  Image: "Image",
  StyleSheet: {
    create: <T,>(styles: T) => styles,
  },
  renderToBuffer: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(),
}));

import { EstimatePdfClipped, EstimateSheetOverflow } from "@/components/estimate-document/CommercialEstimateDocument";
import { renderToBuffer } from "@react-pdf/renderer";
import { layOutPdfInProcess } from "./commercial-pdf-thread.test-utils";

import {
  generateEstimatePdfNow,
  readNativeEstimatePdf,
  getEstimatePdfLayoutConfiguration,
  resolveEstimatePdfPreviewLayout,
  getEstimatePdfStatus,
  markEstimatePdfFailed,
  markEstimatePdfProcessing,
} from "@/lib/estimates/pdf-generator";
import { PdfEstimateTotalsCard } from "@/lib/estimates/pdf-totals-card";
import { COMPANY_INFO } from "@/lib/company-info";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  SENT_ENGINE_1_LINE,
  SENT_ESTIMATE_LIVE_HT_CENTS,
  SENT_ESTIMATE_STORED,
  TODAY_LABOR_ROLE,
} from "@/test/fixtures/sent-estimate";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const GENERATION_TOKEN = "77777777-7777-4777-8777-777777777777";
const LOCK_SESSION_ID = "88888888-8888-4888-8888-888888888888";

type EstimateDocumentMock = {
  status: "processing" | "ready" | "failed";
  file_path?: string | null;
  sha256_hash?: string | null;
  file_size_bytes?: number | null;
  generated_at?: string | null;
  last_error?: string | null;
  layout_options?: Record<string, unknown>;
  terms_snapshot?: Record<string, unknown> | null;
  published_content_revision?: number | null;
  published_purpose?: "legacy" | "manual" | "email" | "workflow" | null;
};

type PdfMockInput = {
  tenantSlug?: string;
  exclusions?: string;
  existingDocument?: EstimateDocumentMock | null;
  termsTemplate?: {
    id: string;
    tenant_id: string;
    title: string;
    body: string;
    version: number;
    policy: "optional" | "default" | "required";
    legal_reviewed_at: string;
  } | null;
  termsTemplateError?: unknown;
  contractorRole?: "principal" | "subcontractor";
  versionStatus?: "draft" | "sending" | "sent" | "accepted" | "archived";
  contentRevision?: number;
  calcSnapshotContentRevision?: number | null;
  calcEngineVersion?: number;
  itemOverrides?: Record<string, unknown>;
  /** TI-768: the interlocutor read with the affaire (its composite-key embed), null without one. */
  customerContact?: Record<string, unknown> | null;
  versionTotals?: {
    total_ht_cents: number;
    total_tax_cents: number;
    total_ttc_cents: number;
  };
  /** The tenant's roles as they are today; a version that never reads them leaves them unread. */
  laborRoles?: Array<{ id: string; hourly_rate_cents: number }>;
  uploadError?: unknown;
  publishError?: unknown;
  documentState?: { value: EstimateDocumentMock | null };
};

function createSupabasePdfMock(input?: PdfMockInput) {
  const documentState =
    input?.documentState ?? { value: input?.existingDocument ?? null };
  const tenantMembershipBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };
  tenantMembershipBuilder.eq.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.order.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.limit.mockResolvedValue({
    data: [
      {
        tenant_id: TENANT_ID,
        role: "engineer",
        is_default: true,
        created_at: "2026-02-21T00:00:00.000Z",
      },
    ],
    error: null,
  });

  const versionSelectBuilder = {
    eq: vi.fn(),
    abortSignal: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        quote_tenant: { slug: input?.tenantSlug ?? "autre-entreprise" },
        exclusions: input?.exclusions ?? "Peinture et percements structurels hors perimetre.",
        id: VERSION_ID,
        tenant_id: TENANT_ID,
        project_id: PROJECT_ID,
        version_number: 1,
        date_devis: "2026-02-21",
        validite_jours: 30,
        margin_multiplier: 1.2,
        margin_mode: "fixed",
        discount_bp: 0,
        tax_rate_bp: 2000,
        contractor_role: input?.contractorRole ?? "principal",
        status: input?.versionStatus ?? "draft",
        rounding_mode: "none",
        rounding_step_cents: 1,
        calc_engine_version: input?.calcEngineVersion ?? 1,
        calc_snapshot_content_revision:
          input?.calcSnapshotContentRevision ?? null,
        total_ht_cents: input?.versionTotals?.total_ht_cents ?? 10000,
        total_tax_cents: input?.versionTotals?.total_tax_cents ?? 2000,
        total_ttc_cents: input?.versionTotals?.total_ttc_cents ?? 12000,
        rounding_adjustment_cents: 0,
        content_revision: input?.contentRevision ?? 1,
        updated_at: "2026-02-21T00:00:00.000Z",
        estimate_projects: {
          id: PROJECT_ID,
          tenant_id: TENANT_ID,
          user_id: USER_ID,
          name: "Projet test",
          reference: "REF-001",
          estimate_reference: "HEX_D26001MM",
          client_name: "Client test",
          site_address: "12 rue du Test\n75001 Paris",
          customer_contact: input?.customerContact ?? null,
        },
      },
      error: null,
    }),
  };
  versionSelectBuilder.eq.mockReturnValue(versionSelectBuilder);
  versionSelectBuilder.abortSignal.mockReturnValue(versionSelectBuilder);

  const itemsResult = {
    data: [
      {
        id: "55555555-5555-4555-8555-555555555555",
        tenant_id: TENANT_ID,
        version_id: VERSION_ID,
        parent_id: null,
        item_type: "line",
        position: 1,
        title: "Ligne",
        description: "u",
        quantity: 1,
        unit_price_ht_cents: 10000,
        tax_rate_bp: 2000,
        k_fo: 1,
        h_mo: 0,
        h_mo_majoration: 1,
        k_mo: 1,
        h_mo_atelier: null,
        k_mo_atelier: null,
        labor_role_atelier_id: null,
        h_mo_chantier: null,
        k_mo_chantier: null,
        labor_role_chantier_id: null,
        pu_ht_cents: 10000,
        labor_role_id: null,
        category_id: null,
        supply_type_id: null,
        selected_supplier_price_id: null,
        line_total_ht_cents: 10000,
        line_tax_cents: 2000,
        line_total_ttc_cents: 12000,
        snapshot_pu_ht_cents: null,
        snapshot_fo_ht_cents: null,
        snapshot_mo_ht_cents: null,
        snapshot_mo_atelier_ht_cents: null,
        snapshot_mo_chantier_ht_cents: null,
        ...input?.itemOverrides,
      },
    ],
    error: null,
  };
  const itemsPromise = Promise.resolve(itemsResult);
  const itemsBuilder = {
    eq: vi.fn(),
    abortSignal: vi.fn().mockReturnThis(),
    order: vi.fn(),
    range: vi.fn((first: number, last: number) =>
      Promise.resolve({
        ...itemsResult,
        data: itemsResult.data.slice(first, last + 1),
        count: itemsResult.data.length,
      }),
    ),
    then: itemsPromise.then.bind(itemsPromise),
  };
  itemsBuilder.eq.mockReturnValue(itemsBuilder);
  itemsBuilder.order.mockReturnValue(itemsBuilder);

  const estimateDocumentsSelectBuilder = {
    eq: vi.fn(),
    maybeSingle: vi.fn(async () => {
      const existingDocument = documentState.value;
      return {
        data:
          existingDocument == null
            ? null
            : {
              id: "66666666-6666-4666-8666-666666666666",
              created_at: "2026-02-21T00:00:00.000Z",
              updated_at: "2026-02-21T00:00:00.000Z",
              tenant_id: TENANT_ID,
              version_id: VERSION_ID,
              file_path: existingDocument.file_path ?? null,
              sha256_hash: existingDocument.sha256_hash ?? null,
              file_size_bytes: existingDocument.file_size_bytes ?? null,
              generated_by: USER_ID,
              generated_at: existingDocument.generated_at ?? null,
              status: existingDocument.status,
              last_error: existingDocument.last_error ?? null,
              layout_options: existingDocument.layout_options ?? {},
              terms_snapshot: existingDocument.terms_snapshot ?? null,
              published_content_revision:
                existingDocument.published_content_revision !== undefined
                  ? existingDocument.published_content_revision
                  : existingDocument.status === "ready"
                    ? 1
                    : null,
              published_purpose:
                existingDocument.published_purpose !== undefined
                  ? existingDocument.published_purpose
                  : existingDocument.status === "ready"
                    ? "legacy"
                    : null,
            },
        error: null,
      };
    }),
  };
  estimateDocumentsSelectBuilder.eq.mockReturnValue(estimateDocumentsSelectBuilder);

  const termsTemplateBuilder = {
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: input?.termsTemplate ?? null,
      error: input?.termsTemplateError ?? null,
    }),
  };
  termsTemplateBuilder.eq.mockReturnValue(termsTemplateBuilder);

  const profileBuilder = {
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: {
        full_name: "Maxime Michel",
        job_title: "Charge d'affaires",
        phone: "06 00 00 00 00",
        work_email: "maxime@example.com",
      },
      error: null,
    }),
  };
  profileBuilder.eq.mockReturnValue(profileBuilder);

  const lockBuilder = {
    eq: vi.fn(),
    gt: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: {
        id: "99999999-9999-4999-8999-999999999999",
        version_id: VERSION_ID,
        user_id: USER_ID,
        session_id: LOCK_SESSION_ID,
        locked_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
      error: null,
    }),
  };
  lockBuilder.eq.mockReturnValue(lockBuilder);
  lockBuilder.gt.mockReturnValue(lockBuilder);
  const dispatchBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        request_contract_version: 2,
        status: "preparing",
        offer_identity_snapshot: {
          schemaVersion: 1,
          version: { id: VERSION_ID, tenantId: TENANT_ID, projectId: PROJECT_ID, contentRevision: input?.contentRevision ?? 1 },
          project: { name: "Projet réservé", reference: "REF-001", estimateReference: "HEX_D26001MM", clientName: "Client réservé", siteAddress: "12 rue du Test\n75001 Paris" },
          issuer: { userId: USER_ID, displayName: "Émetteur réservé", displayRole: null, phone: null, email: null },
          company: COMPANY_INFO,
        },
      },
      error: null,
    }),
  };
  dispatchBuilder.eq.mockReturnValue(dispatchBuilder);

  const upload = vi.fn().mockResolvedValue({ error: input?.uploadError ?? null });
  const createSignedUrl = vi
    .fn()
    .mockResolvedValue({ data: { signedUrl: "https://example.com/signed?token=fictive.token" }, error: null });
  const from = vi.fn((table: string) => {
    if (table === "tenant_memberships") {
      return { select: vi.fn(() => tenantMembershipBuilder) };
    }
    if (table === "estimate_versions") {
      return { select: vi.fn(() => versionSelectBuilder) };
    }
    if (table === "estimate_items") {
      return { select: vi.fn(() => itemsBuilder) };
    }
    if (table === "estimate_documents") {
      return { select: vi.fn(() => estimateDocumentsSelectBuilder) };
    }
    if (table === "estimate_terms_templates") {
      return { select: vi.fn(() => termsTemplateBuilder) };
    }
    if (table === "profiles") {
      return { select: vi.fn(() => profileBuilder) };
    }
    if (table === "draft_locks") {
      return { select: vi.fn(() => lockBuilder) };
    }
    if (table === "estimate_emails") {
      return { select: vi.fn(() => dispatchBuilder) };
    }
    if (table === "labor_roles" && input?.laborRoles) {
      const rolesBuilder = { eq: vi.fn(() => rolesBuilder), in: vi.fn(async () => ({ data: input.laborRoles, error: null })) };
      return { select: vi.fn(() => rolesBuilder) };
    }
    throw new Error(`Unexpected table: ${table}`);
  });

  const callRpc = async (functionName: string, args: Record<string, unknown>) => {
    if (functionName === "begin_estimate_pdf_generation") {
      documentState.value = {
        ...(documentState.value ?? {}),
        status: "processing",
        last_error: null,
      };
      return {
        data: {
          generation_token: GENERATION_TOKEN,
          generation_purpose: args.p_purpose,
          generation_dispatch_id: args.p_dispatch_id,
          generation_content_revision: input?.contentRevision ?? 1,
        },
        error: null,
      };
    }

    if (functionName === "publish_estimate_pdf_generation") {
      if (!input?.publishError) {
        documentState.value = {
          ...(documentState.value ?? {}),
          status: "ready",
          file_path: String(args.p_file_path),
          sha256_hash: String(args.p_sha256_hash),
          file_size_bytes: Number(args.p_file_size_bytes),
          generated_at: String(args.p_generated_at),
          last_error: null,
          published_content_revision: input?.contentRevision ?? 1,
          published_purpose: "manual",
        };
      }
      return {
        data: input?.publishError
          ? null
          : {
              status: "ready",
              file_path: args.p_file_path,
              sha256_hash: args.p_sha256_hash,
            },
        error: input?.publishError ?? null,
      };
    }

    if (functionName === "fail_estimate_pdf_generation") {
      documentState.value = {
        ...(documentState.value ?? {}),
        status: "failed",
        last_error: String(args.p_error_message),
      };
      return {
        data: { status: "failed", last_error: args.p_error_message },
        error: null,
      };
    }

    throw new Error(`Unexpected RPC: ${functionName}`);
  };

  const supabase = {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: USER_ID } },
        error: null,
      }),
    },
    from,
    storage: {
      from: vi.fn(() => ({
        upload,
        createSignedUrl,
      })),
    },
    // The version's items (readAllEstimateItems) come from the items builder; other functions from callRpc.
    rpc: vi.fn((functionName: string, args: Record<string, unknown>) =>
      functionName === "read_order_template_bank"
        ? { data: { tenantId: TENANT_ID, tenantName: "Atelier fictif", revision: 0, bank: null, hydro: false }, error: null }
        : functionName === "read_estimate_version_items" ? itemsBuilder : callRpc(functionName, args)),
    __mocks: {
      upload,
      createSignedUrl,
      documentState,
      from,
    },
  };

  return supabase;
}

function usePdfClients(input?: PdfMockInput) {
  const documentState = { value: input?.existingDocument ?? null };
  const authenticatedSupabase = createSupabasePdfMock({
    ...input,
    documentState,
  });
  const serviceRoleSupabase = createSupabasePdfMock({
    contentRevision: input?.contentRevision,
    uploadError: input?.uploadError,
    publishError: input?.publishError,
    documentState,
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(
    authenticatedSupabase as never,
  );
  vi.mocked(createServiceRoleClient).mockReturnValue(
    serviceRoleSupabase as never,
  );
  return { authenticatedSupabase, serviceRoleSupabase };
}

describe("estimate pdf generator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layOutPdfInProcess();
    vi.mocked(createServiceRoleClient).mockImplementation(() => {
      throw new Error(
        "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.",
      );
    });
  });

  it.each([false, true])("renders the native draft without publishing, issuing or obtaining a lease (preliminary %s)", async preliminary => {
    const { authenticatedSupabase } = usePdfClients({
      tenantSlug: "hydro-express", exclusions: preliminary ? togglePreliminary("") : "Peinture exclue.", contentRevision: 5,
    });
    const bytes = Buffer.from("%PDF-1.7");
    vi.mocked(renderToBuffer).mockResolvedValue(bytes as never);
    const result = await readNativeEstimatePdf(VERSION_ID, 5, DEFAULT_ESTIMATE_PDF_LAYOUT);
    expect(result).toEqual({ buffer: bytes, filename: "HEX_D26001MM.pdf" });
    const doc = vi.mocked(renderToBuffer).mock.calls.at(-1)![0];
    expect(doc.props.title).toBe((preliminary ? "Préchiffrage" : "Devis") + " HEX_D26001MM");
    expect(doc.props.creationDate).toEqual(new Date("2026-02-21T00:00:00Z"));
    expect(createServiceRoleClient).not.toHaveBeenCalled();
    expect(authenticatedSupabase.__mocks.upload).not.toHaveBeenCalled();
    expect(authenticatedSupabase.__mocks.documentState.value).toBeNull();
  });

  it.each([null, 0])("preserves a V1 draft quantity of %s without weakening publication", async quantity => {
    const options = { tenantSlug: "hydro-express", calcEngineVersion: 1, itemOverrides: { quantity } };
    const { authenticatedSupabase } = usePdfClients(options);
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("%PDF-1.7") as never);
    await readNativeEstimatePdf(VERSION_ID, 1, DEFAULT_ESTIMATE_PDF_LAYOUT);
    const markup = renderToStaticMarkup(vi.mocked(renderToBuffer).mock.calls.at(-1)![0]);
    const text = markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain(quantity === null ? "Ligne - u" : "Ligne 0 u");
    expect(authenticatedSupabase.__mocks.upload).not.toHaveBeenCalled();
    if (quantity === null) {
      usePdfClients(options);
      await expect(generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" }))
        .rejects.toMatchObject({ code: "OFFER_CAPTURE_SOURCE_INVALID" });
      expect(renderToBuffer).toHaveBeenCalledTimes(1);
    }
  });

  it("prints an unpriced blank quantity as a dash and preserves an explicit zero in a V3 draft", async () => {
    usePdfClients({ tenantSlug: "hydro-express", calcEngineVersion: 3, contentRevision: 5 });
    const lines = [1, 2].map(n => v3Line(n, { pricing_status: "included", unit_code: "u" }));
    const snapshot = projectEstimateV3Snapshot(computeEstimateV3Breakdown({ params: v3Params(), items: lines }));
    const items = lines.map((line, position) => ({
      ...line, ...snapshot.items[position], position, title: position ? "Explicit" : "Missing", quantity: position ? 0 : null,
    }));
    vi.mocked(loadEstimateV3DocumentSource).mockResolvedValueOnce({
      version: { ...snapshot.version, currency: "EUR", validite_jours: 30, tax_rate_bp: 2000, contractor_role: "principal",
        rounding_adjustment_cents: 0, calc_snapshot_context: snapshot.context },
      items, frozen: false, unreadableOfferChoiceIds: [],
    } as unknown as Awaited<ReturnType<typeof loadEstimateV3DocumentSource>>);
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("%PDF-1.7") as never);
    await readNativeEstimatePdf(VERSION_ID, 5, DEFAULT_ESTIMATE_PDF_LAYOUT);
    const markup = renderToStaticMarkup(vi.mocked(renderToBuffer).mock.calls.at(-1)![0]);
    const text = markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Missing - u");
    expect(text).toContain("Explicit 0 u");
    expect(items[0].quantity).toBeNull();
    expect(createServiceRoleClient).not.toHaveBeenCalled();
  });

  it.each([true, false])("reuses a prepared summary and its optional annex on direct download (%s)", async includeTerms => {
    const layout = { ...ESTIMATE_PDF_PRESETS.decision_summary, includeTerms };
    usePdfClients({
      existingDocument: { status: "ready", published_content_revision: 1, layout_options: layout },
      termsTemplate: { id: GENERATION_TOKEN, tenant_id: TENANT_ID, title: "Conditions", body: "Clause de test",
        version: 3, policy: "optional", legal_reviewed_at: "2026-10-01T12:00:00Z" },
    });
    const requested = requestedEstimatePdfLayout({ revision: "1", download: "1" });
    expect(requested).toBeUndefined();
    expect((await resolveEstimatePdfPreviewLayout(VERSION_ID, requested)).layout).toEqual(layout);
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("%PDF-1.7") as never);
    await readNativeEstimatePdf(VERSION_ID, 1, requested);
    const printed = JSON.stringify(vi.mocked(renderToBuffer).mock.calls.at(-1)![0]);
    expect(printed.includes("Clause de test")).toBe(includeTerms);
    expect(printed).not.toContain("PU HT");
  });

  it.each([false, true])("includes default terms unless deselected (empty reservation %s)", async reserved => {
    usePdfClients({ existingDocument: reserved ? { status: "failed", layout_options: {} } : null, termsTemplate: { id: GENERATION_TOKEN, tenant_id: TENANT_ID, title: "Conditions",
      body: "Clause initiale", version: 1, policy: "default", legal_reviewed_at: "2026-10-01T12:00:00Z" } });
    expect((await resolveEstimatePdfPreviewLayout(VERSION_ID)).layout.includeTerms).toBe(true);
    const explicit = requestedEstimatePdfLayout({ terms: "0" });
    expect((await resolveEstimatePdfPreviewLayout(VERSION_ID, explicit)).layout.includeTerms).toBe(false);
  });

  it("refuses a native download for an outdated revision before reading the rows", async () => {
    usePdfClients({ contentRevision: 7 });
    await expect(readNativeEstimatePdf(VERSION_ID, 6, DEFAULT_ESTIMATE_PDF_LAYOUT))
      .rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    expect(createServiceRoleClient).not.toHaveBeenCalled();
    expect(renderToBuffer).not.toHaveBeenCalled();
  });

  it("uploads once after a CPU render outlives the pooled connection", async () => {
    // IO01 on Node24.22: render finishes but a pooled socket closed during CPU
    // work causes the first immutable upload to fail with ECONNRESET.
    const networkState = new Int32Array(new SharedArrayBuffer(8));
    const worker = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      const state = new Int32Array(workerData);
      const http = require("node:http");
      const requests = [];
      const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", chunk => chunks.push(chunk));
        req.on("end", () => {
          requests.push({ path: req.url, body: Buffer.concat(chunks).toString() });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ Key: "estimate-documents/fixture.pdf" }));
        });
      });
      server.on("connection", socket => {
        Atomics.add(state, 0, 1);
        socket.on("close", () => { Atomics.add(state, 1, 1); Atomics.notify(state, 1); });
      });
      server.keepAliveTimeout = 3000;
      server.keepAliveTimeoutBuffer = 0;
      parentPort.on("message", () => parentPort.postMessage(requests));
      server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port));
    `, { eval: true, workerData: networkState.buffer });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
      });
      const storage = createClient(`http://127.0.0.1:${port}`, "owned-test-key", {
        auth: { autoRefreshToken: false, persistSession: false },
      }).storage.from("estimate-documents");
      for (let index = 0; index < 6; index += 1) {
        expect((await storage.upload(`warm-${index}.pdf`, Buffer.from("warm"))).error).toBeNull();
      }
      const buffer = Buffer.from("%PDF-owned-cpu-render");
      vi.mocked(renderToBuffer).mockImplementation(async () => {
        // Observe the server-side close without letting this client's loop run.
        const warmed = Atomics.load(networkState, 0);
        expect(warmed).toBeGreaterThan(0);
        const deadline = Date.now() + 6000;
        while (Atomics.load(networkState, 1) < warmed && Date.now() < deadline) {
          Atomics.wait(networkState, 1, Atomics.load(networkState, 1), deadline - Date.now());
        }
        expect(Atomics.load(networkState, 1)).toBe(warmed);
        return buffer as never;
      });
      const { serviceRoleSupabase } = usePdfClients();
      serviceRoleSupabase.__mocks.upload.mockImplementation(storage.upload.bind(storage));
      await expect(generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" }))
        .resolves.toMatchObject({ status: "ready" });
      const requests = await new Promise<{ path: string; body: string }[]>((resolve) => {
        worker.once("message", resolve);
        worker.postMessage("requests");
      });
      const hash = createHash("sha256").update(buffer).digest("hex");
      expect(requests.filter(request => !request.path.includes("/warm-"))).toEqual([{
        path: `/storage/v1/object/estimate-documents/${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}/${hash}.pdf`,
        body: buffer.toString(),
      }]);
      expect(serviceRoleSupabase.__mocks.upload).toHaveBeenCalledOnce();
      expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith("publish_estimate_pdf_generation", expect.any(Object));
    } finally {
      await worker.terminate();
    }
  }, 15_000);

  it("explains a fixed page overflow without uploading or publishing a truncated copy", async () => {
    const { serviceRoleSupabase } = usePdfClients();
    vi.mocked(renderToBuffer).mockRejectedValueOnce(new EstimateSheetOverflow("terms"));
    await expect(generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" }))
      .rejects.toMatchObject({ status: 422, code: "ESTIMATE_PDF_PAGE_OVERFLOW", message: expect.stringContaining("CGV") });
    expect(serviceRoleSupabase.__mocks.upload).not.toHaveBeenCalled();
    expect(serviceRoleSupabase.rpc).not.toHaveBeenCalledWith("publish_estimate_pdf_generation", expect.anything());
    expect(serviceRoleSupabase.rpc).toHaveBeenLastCalledWith("fail_estimate_pdf_generation",
      expect.objectContaining({ p_generation_token: GENERATION_TOKEN }));
  });

  it("refuses a document that lost rows in the layout, without publishing it", async () => {
    const { serviceRoleSupabase } = usePdfClients();
    const clipped = { type: "DOCUMENT", children: [{ type: "PAGE", children: [{ type: "VIEW", box: { top: 44, height: 52000 } }] }] };
    vi.mocked(renderToBuffer).mockImplementationOnce(async (document) => {
      // react-pdf calls onRender with its layout once the document is laid out; what it throws rejects the render.
      const { onRender } = document.props as { onRender(rendered: unknown): void };
      expect(() => onRender({ _INTERNAL__LAYOUT__DATA_: clipped })).toThrow(EstimatePdfClipped);
      throw new EstimatePdfClipped();
    });
    await expect(generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" }))
      .rejects.toMatchObject({ status: 422, code: "ESTIMATE_PDF_PAGE_OVERFLOW", message: expect.stringContaining("des lignes manqueraient") });
    expect(serviceRoleSupabase.rpc).not.toHaveBeenCalledWith("publish_estimate_pdf_generation", expect.anything());
  });

  it("renders reverse-charge PDFs without VAT or TTC amounts and with the legal notice", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(
      Buffer.from("pdf-binary") as never
    );
    usePdfClients({
      contractorRole: "subcontractor",
    });

    await generateEstimatePdfNow(VERSION_ID, {
      force: true,
      triggeredBy: "manual",
    });

    const renderedDocument = JSON.stringify(
      vi.mocked(renderToBuffer).mock.calls[0]?.[0]
    );
    const renderedTotals = JSON.stringify(
      PdfEstimateTotalsCard({
        totalHtCents: 12000,
        totalTaxCents: 0,
        amountDueCents: 12000,
        roundingAdjustmentCents: 0,
        currency: "EUR",
        taxRateBp: 2000,
        vatReverseCharge: true,
      })
    );
    expect(renderedDocument).toContain("Autoliquidation");
    expect(renderedTotals).toContain("Total HT");
    expect(renderedTotals).not.toContain("Total TTC");
    expect(renderedDocument).not.toMatch(
      /"children":(?:\["TVA(?: [^"]*)?"\]|"TVA(?: [^"]*)?")/
    );
    expect(renderedTotals).not.toContain("TVA");
    // Revue de 2283fff9f : hors autoliquidation, le récapitulatif nomme le taux (« TVA 0,20 € » le taisait).
    const taxedTotals = JSON.stringify(PdfEstimateTotalsCard({ totalHtCents: 12000, totalTaxCents: 660,
      amountDueCents: 12660, roundingAdjustmentCents: 0, currency: "EUR", taxRateBp: 550, vatReverseCharge: false }));
    expect(taxedTotals).toContain('"children":"TVA 5,5 %"');
  });

  // TI-686 D10/D12 (H9): a takeoff line forced past the apply guard, or entered as a hypothesis, prints as an ordinary
  // priced line. Its marker (source_metadata.takeoff_provision) is internal: neither the client contract the PDF
  // publishes nor the rendered document carries it.
  const publishedCopy = (serviceRoleSupabase: ReturnType<typeof usePdfClients>["serviceRoleSupabase"]) => {
    const publication = vi.mocked(serviceRoleSupabase.rpc).mock.calls
      .find(([name]) => name === "publish_estimate_pdf_generation")?.[1] as Record<string, unknown> | undefined;
    return {
      contract: JSON.stringify(publication?.p_client_contract_snapshot),
      document: JSON.stringify(vi.mocked(renderToBuffer).mock.calls.at(-1)?.[0]),
    };
  };
  it.each([
    ["a forced line", { forced: true, forced_reason: null, entry_category: null }],
    ["an entered hypothesis", { forced: false, forced_reason: null, entry_category: "hypothesis" }],
  ])("prints %s of the takeoff as an ordinary priced line", async (_name, source) => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const itemId = "c3000000-0000-4000-8000-000000000301";
    const line = { source_provider: "takeoff", source_file_name: "plan-fictif.pdf", source_page: 3 };

    const ordinaryClients = usePdfClients({ itemOverrides: { ...line, source_metadata: { takeoff_item_id: itemId } } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const ordinary = publishedCopy(ordinaryClients.serviceRoleSupabase);
    const provisionClients = usePdfClients({ itemOverrides: { ...line, source_metadata: { takeoff_item_id: itemId,
      takeoff_provision: { version: 1, job_id: "c3000000-0000-4000-8000-000000000201",
        sources: [{ takeoff_item_id: itemId, ...source }] } } } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const provision = publishedCopy(provisionClients.serviceRoleSupabase);

    expect(ordinary.contract).toContain("\"saleHtCents\":10000");
    expect(provision).toEqual(ordinary);
    for (const printed of [provision.contract, provision.document]) {
      expect(printed).not.toMatch(/takeoff_provision|Provision interne|Hypothèse|forç|dérogation/);
    }
  });

  // TI-768: the affaire's interlocutor is captured in the published copy as public.capture_estimate_offer_identity
  // captures it (the publication compares both), and printed under the client; absent, the key is absent.
  it("publishes and prints the affaire's interlocutor, built as the SQL capture builds it", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const withContact = usePdfClients({ customerContact: { first_name: "Jean \t Marc", last_name: "Fictif",
      job_title: "Conducteur de travaux", phone: "06 00 00 00 01", email: null } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const published = vi.mocked(withContact.serviceRoleSupabase.rpc).mock.calls
      .find(([name]) => name === "publish_estimate_pdf_generation")?.[1] as { p_client_contract_snapshot: { project: unknown } };
    expect(published.p_client_contract_snapshot.project).toEqual({ name: "Projet test", reference: "REF-001",
      estimateReference: "HEX_D26001MM", clientName: "Client test", siteAddress: "12 rue du Test\n75001 Paris",
      clientContact: { name: "Jean Marc Fictif", jobTitle: "Conducteur de travaux", phone: "06 00 00 00 01", email: null } });
    const printed = JSON.stringify(vi.mocked(renderToBuffer).mock.calls.at(-1)?.[0]);
    expect(printed).toContain("À l'attention de Jean Marc Fictif");
    expect(printed).toContain("Tél. 06 00 00 00 01");

    const withoutContact = usePdfClients({ customerContact: null });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const bare = vi.mocked(withoutContact.serviceRoleSupabase.rpc).mock.calls
      .find(([name]) => name === "publish_estimate_pdf_generation")?.[1] as { p_client_contract_snapshot: { project: object } };
    expect(Object.hasOwn(bare.p_client_contract_snapshot.project, "clientContact")).toBe(false);
    expect(JSON.stringify(vi.mocked(renderToBuffer).mock.calls.at(-1)?.[0])).not.toContain("attention de");
  });

  // A version that is no longer a draft is read from its frozen amounts on every surface. The line of
  // src/test/fixtures/sent-estimate.ts was sent at 12,00 €/h; its role costs 15,00 €/h today.
  it("publishes a sent engine-1 version with its stored amounts, not today's hourly rate", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const sentEngineOne = (versionStatus: "draft" | "sending") => ({
      versionStatus,
      itemOverrides: {
        quantity: SENT_ENGINE_1_LINE.quantity, unit_price_ht_cents: SENT_ENGINE_1_LINE.unit_price_ht_cents,
        h_mo: SENT_ENGINE_1_LINE.h_mo, labor_role_id: TODAY_LABOR_ROLE.id,
        pu_ht_cents: SENT_ESTIMATE_STORED.unitPriceCents, line_total_ht_cents: SENT_ESTIMATE_STORED.htCents,
        line_tax_cents: SENT_ESTIMATE_STORED.taxCents, line_total_ttc_cents: SENT_ESTIMATE_STORED.ttcCents,
      },
      versionTotals: {
        total_ht_cents: SENT_ESTIMATE_STORED.htCents,
        total_tax_cents: SENT_ESTIMATE_STORED.taxCents,
        total_ttc_cents: SENT_ESTIMATE_STORED.ttcCents,
      },
      laborRoles: [TODAY_LABOR_ROLE],
    });
    const publishedTotals = (clients: ReturnType<typeof usePdfClients>) =>
      (JSON.parse(publishedCopy(clients.serviceRoleSupabase).contract) as { totals: Record<string, number> }).totals;

    const draft = usePdfClients(sentEngineOne("draft"));
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    expect(publishedTotals(draft).saleHtCents).toBe(SENT_ESTIMATE_LIVE_HT_CENTS);

    const sending = usePdfClients(sentEngineOne("sending"));
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "send" });
    expect(publishedTotals(sending)).toMatchObject({
      saleHtCents: SENT_ESTIMATE_STORED.htCents,
      taxCents: SENT_ESTIMATE_STORED.taxCents,
      payableTtcCents: SENT_ESTIMATE_STORED.ttcCents,
    });
  });

  // TI-682, lot C (D25): the internal reason of an exclusion never reaches the published client copy nor the document.
  it("never publishes nor prints the internal reason of an exclusion", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const ordinaryClients = usePdfClients({ itemOverrides: { was_not_priced: false, status_reason: null } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const ordinary = publishedCopy(ordinaryClients.serviceRoleSupabase);
    const reasonClients = usePdfClients({ itemOverrides: { was_not_priced: true,
      status_reason: { code: "client_supplied", note: "MOTIF CONFIDENTIEL fourni par le client" } } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const reasoned = publishedCopy(reasonClients.serviceRoleSupabase);

    expect(ordinary.contract).toContain("\"saleHtCents\":10000");
    expect(reasoned).toEqual(ordinary);
    for (const printed of [reasoned.contract, reasoned.document]) {
      expect(printed).not.toMatch(/MOTIF CONFIDENTIEL|status_reason|was_not_priced|client_supplied|Fourni ou réalisé/);
    }
  });

  // TI-682, lot C, PR 4 (D28): the basis and reason of a written reserve never reach the published copy nor the PDF.
  it("never publishes nor prints the basis or the reason of a written reserve", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const ordinaryClients = usePdfClients({ itemOverrides: { offer_choice: null } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const ordinary = publishedCopy(ordinaryClients.serviceRoleSupabase);
    const reserveClients = usePdfClients({ itemOverrides: { offer_choice: { kind: "reserve", basis: "private_estimate",
      code: "quantity_not_determinable", note: "RÉSERVE CONFIDENTIELLE du chiffreur", decided_by: "11111111-1111-4111-8111-111111111111",
      decided_at: "2026-11-11T18:02:23.123456+00:00" } } });
    await generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" });
    const reserved = publishedCopy(reserveClients.serviceRoleSupabase);

    expect(reserved).toEqual(ordinary);
    for (const printed of [reserved.contract, reserved.document]) {
      expect(printed).not.toMatch(/RÉSERVE CONFIDENTIELLE|offer_choice|private_estimate|quantity_not_determinable|Devis privé|Quantité impossible/);
    }
  });

  it("keeps unexpected CGV loading errors visible", async () => {
    const supabase = createSupabasePdfMock({
      termsTemplateError: {
        code: "42501",
        message: "permission denied for table estimate_terms_templates",
        details: null,
        hint: null,
      },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(getEstimatePdfLayoutConfiguration(VERSION_ID)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Accès refusé.",
    });
  });

  it("uses service-role for mutations and the authenticated client for signing", async () => {
    const buffer = Buffer.from("pdf-binary");
    vi.mocked(renderToBuffer).mockResolvedValue(buffer as never);

    const { authenticatedSupabase, serviceRoleSupabase } = usePdfClients();

    await generateEstimatePdfNow(VERSION_ID, {
      force: true,
      triggeredBy: "manual",
    });

    expect(serviceRoleSupabase.__mocks.upload).toHaveBeenCalled();
    expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith(
      "publish_estimate_pdf_generation",
      expect.any(Object),
    );
    expect(serviceRoleSupabase.__mocks.createSignedUrl).not.toHaveBeenCalled();
    expect(authenticatedSupabase.__mocks.upload).not.toHaveBeenCalled();
    expect(authenticatedSupabase.__mocks.createSignedUrl).toHaveBeenCalled();
  });

  it.each([true, false])("conserve la présence d’une annexe sur une ancienne copie de préchiffrage (%s)",
    async (includeTerms) => {
      usePdfClients({ tenantSlug: "hydro-express", versionStatus: "sent", exclusions: togglePreliminary("Hors peinture"),
        existingDocument: { status: "ready", layout_options: { ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms } } });
      const preview = await resolveEstimatePdfPreviewLayout(VERSION_ID, DEFAULT_ESTIMATE_PDF_LAYOUT);
      expect(Boolean(preview.originalOnly)).toBe(includeTerms);
      expect(preview.terms).toBeNull();
    });

  it("joint les CGV actives au nouveau devis même lorsque la préférence locale est désactivée", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const fixture: PdfMockInput = { tenantSlug: "hydro-express", termsTemplate: {
      id: "77777777-7777-4777-8777-777777777777", tenant_id: TENANT_ID, title: "CGV entreprise",
      body: "Texte témoin approuvé.", version: 3, policy: "required", legal_reviewed_at: "2026-10-01T12:00:00Z",
    } };
    const expected = { version: 3, body: fixture.termsTemplate!.body, templateId: fixture.termsTemplate!.id };
    usePdfClients(fixture);
    expect(await resolveEstimatePdfPreviewLayout(VERSION_ID, DEFAULT_ESTIMATE_PDF_LAYOUT)).toMatchObject({
      layout: { includeTerms: true }, terms: expected,
    });
    const { serviceRoleSupabase } = usePdfClients(fixture);
    await generateEstimatePdfNow(VERSION_ID, { force: true, layout: DEFAULT_ESTIMATE_PDF_LAYOUT });
    expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith("publish_estimate_pdf_generation", expect.objectContaining({
      p_layout_options: expect.objectContaining({ includeTerms: true }), p_terms_snapshot: expect.objectContaining(expected),
    }));
  });

  it("annonce en préparation la version conservée dans le PDF et la politique active", async () => {
    const stored = { templateId: "original", title: "Premières CGV", version: 1, body: "Texte conservé.",
      legalReviewedAt: "2026-01-15T00:00:00.000Z", capturedAt: "2026-02-01T00:00:00.000Z" };
    usePdfClients({ tenantSlug: "hydro-express", existingDocument: { status: "ready", terms_snapshot: stored },
      termsTemplate: { id: "nouveau", tenant_id: TENANT_ID, title: "CGV actuelles", body: "Texte actuel.",
        version: 2, policy: "required", legal_reviewed_at: stored.legalReviewedAt } });
    expect((await getEstimatePdfLayoutConfiguration(VERSION_ID)).terms).toMatchObject({
      title: stored.title, version: 1, policy: "required", available: true,
    });
  });

  it.each([true, false])("réimprime uniquement les CGV de la copie émise (%s)", async includeTerms => {
    const stored = { templateId: "ancienne", title: "CGV", version: 1, body: "Texte émis.",
      legalReviewedAt: "2026-01-15T00:00:00.000Z", capturedAt: "2026-02-01T00:00:00.000Z" };
    usePdfClients({ tenantSlug: "hydro-express", versionStatus: "sent",
      existingDocument: { status: "ready", layout_options: { ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms }, terms_snapshot: stored },
      termsTemplateError: { code: "42501", message: "must not read live terms" } });
    const preview = await resolveEstimatePdfPreviewLayout(VERSION_ID, { ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms: !includeTerms });
    expect(preview.layout.includeTerms).toBe(includeTerms);
    expect(preview.terms).toEqual(includeTerms ? stored : null);
  });
  it("exclut les CGV du préchiffrage jusque dans la copie publiée malgré une préférence contraire", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const stored = { templateId: "77777777-7777-4777-8777-777777777777", title: "CGV historiques",
      body: "Clause témoin", version: 1, legalReviewedAt: "2026-01-15T00:00:00.000Z", capturedAt: "2026-02-01T00:00:00.000Z" };
    const fixture: PdfMockInput = {
      tenantSlug: "hydro-express", exclusions: togglePreliminary("Hors peinture"),
      existingDocument: { status: "ready", file_path: `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}.pdf`,
        generated_at: "2026-02-21T00:00:00.000Z", terms_snapshot: stored },
      termsTemplate: { id: stored.templateId, tenant_id: TENANT_ID, title: stored.title, body: stored.body,
        version: 2, policy: "required", legal_reviewed_at: stored.legalReviewedAt },
    };
    const requested = { ...DEFAULT_ESTIMATE_PDF_LAYOUT, includeTerms: true };
    // Neither the issuer nor a client-supplied layout may activate template A for a different tenant.
    usePdfClients({ ...fixture, tenantSlug: "autre-entreprise" });
    expect(await getEstimatePdfLayoutConfiguration(VERSION_ID)).not.toHaveProperty("preliminary");
    usePdfClients({ ...fixture, tenantSlug: "autre-entreprise" });
    expect(await resolveEstimatePdfPreviewLayout(VERSION_ID, requested)).toMatchObject({
      templateA: false, layout: { includeTerms: true }, terms: { body: stored.body },
    });
    usePdfClients(fixture);
    expect(await getEstimatePdfLayoutConfiguration(VERSION_ID)).toMatchObject({
      preliminary: true, hasConditions: true, terms: { available: false, title: null, version: null },
    });
    usePdfClients(fixture);
    expect(await resolveEstimatePdfPreviewLayout(VERSION_ID, requested)).toEqual({
      layout: { ...requested, includeTerms: false }, terms: null, templateA: true,
    });
    const { serviceRoleSupabase } = usePdfClients(fixture);
    await generateEstimatePdfNow(VERSION_ID, { force: true, layout: requested });
    expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith("publish_estimate_pdf_generation",
      expect.objectContaining({ p_layout_options: expect.objectContaining({ includeTerms: false }), p_terms_snapshot: null }));
  });

  it("conserve le snapshot CGV initial lors d'une regeneration sans annexe", async () => {
    const buffer = Buffer.from("pdf-binary");
    vi.mocked(renderToBuffer).mockResolvedValue(buffer as never);
    const storedSnapshot = {
      templateId: "77777777-7777-4777-8777-777777777777",
      title: "CGV historiques",
      body: "Texte juridiquement valide lors de l'emission.",
      version: 2,
      legalReviewedAt: "2026-01-15T00:00:00.000Z",
      capturedAt: "2026-02-01T00:00:00.000Z",
    };
    const { serviceRoleSupabase } = usePdfClients({
      existingDocument: {
        status: "ready",
        file_path: `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}.pdf`,
        generated_at: "2026-02-21T00:00:00.000Z",
        terms_snapshot: storedSnapshot,
      },
      termsTemplate: {
        id: "88888888-8888-4888-8888-888888888888",
        tenant_id: TENANT_ID,
        title: "CGV actuelles",
        body: "Nouvelle version qui ne doit pas remplacer le snapshot.",
        version: 3,
        policy: "optional",
        legal_reviewed_at: "2026-07-01T00:00:00.000Z",
      },
    });

    await generateEstimatePdfNow(VERSION_ID, {
      force: true,
      layout: {
        preset: "client_detailed",
        detailLevel: "lines",
        priceMode: "unit_and_total",
        density: "standard",
        showNumbering: true,
        showSectionSubtotals: true,
        conditionsPlacement: "auto",
        includeTerms: false,
      },
    });

    expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith(
      "publish_estimate_pdf_generation",
      expect.objectContaining({ p_terms_snapshot: storedSnapshot }),
    );
    expect(renderToStaticMarkup(vi.mocked(renderToBuffer).mock.calls[0]![0])).not.toContain(
      storedSnapshot.body
    );
  });

  it("keeps a historical commercial-name PDF readable after finalization", async () => {
    const legacyCommercialPath = `${TENANT_ID}/${PROJECT_ID}/HEX_D26001MM_V1.pdf`;
    const authenticatedSupabase = createSupabasePdfMock({
      versionStatus: "sent",
      existingDocument: {
        status: "ready",
        file_path: legacyCommercialPath,
        sha256_hash: "a".repeat(64),
        file_size_bytes: 42,
        generated_at: "2026-02-21T00:00:00.000Z",
        published_content_revision: 1,
        published_purpose: "legacy",
      },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(
      authenticatedSupabase as never,
    );

    // A historical document has no copy: the placeholder name of the e-mail attachment, as for a sent one.
    const status = await getEstimatePdfStatus(VERSION_ID);
    expect(status).toMatchObject({
      status: "ready",
      file_path: legacyCommercialPath,
      download_filename: "Devis_émis.pdf",
    });
    // Revue de 2283fff9f : storage-js encodait deux fois `download` (`Devis_%C3%A9mis.pdf`) ; il est posé une fois.
    expect(authenticatedSupabase.__mocks.createSignedUrl).toHaveBeenCalledWith(legacyCommercialPath, 3600);
    const signed = new URL(status.status === "ready" ? status.download_url : "");
    expect(signed.searchParams.get("download")).toBe("Devis_émis.pdf");
    expect(signed.searchParams.get("token")).toBe("fictive.token");
    expect(signed.search).not.toContain("%25");
  });

  it("keeps a failed regeneration failed when an older publication remains", async () => {
    const previousPath = `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}.pdf`;
    const { authenticatedSupabase, serviceRoleSupabase } = usePdfClients({
      existingDocument: {
        status: "ready",
        file_path: previousPath,
        sha256_hash: "a".repeat(64),
        file_size_bytes: 42,
        generated_at: "2026-02-21T00:00:00.000Z",
        published_content_revision: 1,
        published_purpose: "legacy",
      },
    });

    const claim = await markEstimatePdfProcessing(VERSION_ID, LOCK_SESSION_ID);
    await markEstimatePdfFailed(VERSION_ID, "rendu interrompu", claim);
    const status = await getEstimatePdfStatus(VERSION_ID);

    expect(status).toEqual({
      status: "failed",
      last_error: "rendu interrompu",
    });
    expect(serviceRoleSupabase.__mocks.documentState.value).toMatchObject({
      status: "failed",
      file_path: previousPath,
      published_content_revision: 1,
    });
    expect(authenticatedSupabase.__mocks.createSignedUrl).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "a stale content revision",
      contentRevision: 2,
      publishedContentRevision: 1,
      lastError: null,
      expectedError:
        "Le document PDF ne correspond plus à la révision courante du devis.",
    },
    {
      label: "an unfinished failed attempt",
      contentRevision: 1,
      publishedContentRevision: 1,
      lastError: "generation echouee",
      expectedError: "generation echouee",
    },
  ])("does not expose ready metadata with $label", async (testCase) => {
    const supabase = createSupabasePdfMock({
      contentRevision: testCase.contentRevision,
      existingDocument: {
        status: "ready",
        file_path: `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}.pdf`,
        sha256_hash: "a".repeat(64),
        file_size_bytes: 42,
        generated_at: "2026-02-21T00:00:00.000Z",
        published_content_revision: testCase.publishedContentRevision,
        last_error: testCase.lastError,
      },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(getEstimatePdfStatus(VERSION_ID)).resolves.toEqual({
      status: "failed",
      last_error: testCase.expectedError,
    });
    expect(supabase.__mocks.createSignedUrl).not.toHaveBeenCalled();
  });

  it("regenerates instead of returning a stale cached publication", async () => {
    const buffer = Buffer.from("revision-2-pdf");
    vi.mocked(renderToBuffer).mockResolvedValue(buffer as never);
    const { authenticatedSupabase, serviceRoleSupabase } = usePdfClients({
      contentRevision: 2,
      existingDocument: {
        status: "ready",
        file_path: `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}.pdf`,
        sha256_hash: "a".repeat(64),
        file_size_bytes: 42,
        generated_at: "2026-02-21T00:00:00.000Z",
        published_content_revision: 1,
      },
    });

    const result = await generateEstimatePdfNow(VERSION_ID);

    expect(serviceRoleSupabase.__mocks.upload).toHaveBeenCalledOnce();
    expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith(
      "begin_estimate_pdf_generation",
      expect.any(Object),
    );
    // The saved file is named after the frozen reference, like the e-mail attachment.
    expect(result).toMatchObject({ download_filename: "HEX_D26001MM.pdf" });
    expect(authenticatedSupabase.__mocks.createSignedUrl).toHaveBeenCalledWith(result.file_path, 3600);
    expect(new URL(result.download_url).searchParams.get("download")).toBe("HEX_D26001MM.pdf");
  });

  it("does not sign a forged cached path and regenerates the canonical PDF", async () => {
    const buffer = Buffer.from("pdf-binary");
    vi.mocked(renderToBuffer).mockResolvedValue(buffer as never);
    const { authenticatedSupabase, serviceRoleSupabase } = usePdfClients({
      existingDocument: {
        status: "ready",
        file_path: "foreign-tenant/foreign-project/private.pdf",
        sha256_hash: "a".repeat(64),
        file_size_bytes: 42,
        generated_at: "2026-02-21T00:00:00.000Z",
      },
    });

    const result = await generateEstimatePdfNow(VERSION_ID);
    const expectedHash = createHash("sha256")
      .update(buffer)
      .digest("hex")
      .toLowerCase();
    const expectedPath = `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}/${expectedHash}.pdf`;

    expect(serviceRoleSupabase.__mocks.upload).toHaveBeenCalledWith(
      expectedPath,
      buffer,
      expect.any(Object)
    );
    expect(authenticatedSupabase.__mocks.createSignedUrl).toHaveBeenCalledWith(expectedPath, 3600);
    expect(authenticatedSupabase.__mocks.createSignedUrl).not.toHaveBeenCalledWith(
      "foreign-tenant/foreign-project/private.pdf",
      expect.any(Number)
    );
    expect(result.file_path).toBe(expectedPath);
  });

  it.each(["sent", "accepted", "archived"] as const)(
    "refuses to replace a contractual PDF for a %s estimate",
    async (versionStatus) => {
      const supabase = createSupabasePdfMock({
        versionStatus,
        existingDocument: {
          status: "ready",
          file_path: `${TENANT_ID}/${PROJECT_ID}/${VERSION_ID}.pdf`,
          sha256_hash: "a".repeat(64),
          file_size_bytes: 42,
          generated_at: "2026-02-21T00:00:00.000Z",
        },
      });
      vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

      await expect(
        generateEstimatePdfNow(VERSION_ID, {
          force: true,
          triggeredBy: "manual",
        })
      ).rejects.toMatchObject({
        status: 403,
        code: "ESTIMATE_PDF_CONTRACT_IMMUTABLE",
      });
      await expect(markEstimatePdfProcessing(VERSION_ID)).rejects.toMatchObject({
        status: 403,
        code: "ESTIMATE_PDF_CONTRACT_IMMUTABLE",
      });
      expect(supabase.__mocks.upload).not.toHaveBeenCalled();
      expect(supabase.rpc).not.toHaveBeenCalled();
    }
  );

  // Lot 2, sous-lot 2.1 (docs/testing/estimate-engine-v3-2.1.md, F-TS-04). Publier le PDF
  // contractuel d'un moteur inconnu le relirait comme une v1 : le refus est nommé avant tout
  // gel, rendu, dépôt ou appel SQL de publication. Réaligné en 2.7 (estimate-engine-v3-2.7.md §11.4,
  // « Tests existants à réaligner ») : la v3 est désormais émise (contrat client 2, parcours
  // V3M01/V3M02) ; le refus avant tout effet reste exigé pour un moteur hors domaine.
  it("refuses to publish a document of an unknown engine before claiming, freezing, rendering or uploading", async () => {
    const { authenticatedSupabase, serviceRoleSupabase } = usePdfClients({ calcEngineVersion: 4 });

    await expect(markEstimatePdfProcessing(VERSION_ID, LOCK_SESSION_ID)).rejects.toMatchObject({
      code: "ESTIMATE_CALC_ENGINE_UNSUPPORTED",
    });
    await expect(
      generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" })
    ).rejects.toMatchObject({ code: "ESTIMATE_CALC_ENGINE_UNSUPPORTED" });

    expect(renderToBuffer).not.toHaveBeenCalled();
    expect(authenticatedSupabase.__mocks.upload).not.toHaveBeenCalled();
    expect(serviceRoleSupabase.__mocks.upload).not.toHaveBeenCalled();
    expect(authenticatedSupabase.rpc).not.toHaveBeenCalled();
    expect(serviceRoleSupabase.rpc).not.toHaveBeenCalled();
  });

  // An engine-3 draft is issued from the snapshot frozen just before; a draft changed since then would
  // print amounts that no longer describe it.
  it("refuses to print an engine-3 draft whose snapshot no longer describes its revision", async () => {
    const { authenticatedSupabase, serviceRoleSupabase } = usePdfClients({
      calcEngineVersion: 3, contentRevision: 5, calcSnapshotContentRevision: 4,
    });

    await expect(
      generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy: "manual" })
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });

    expect(renderToBuffer).not.toHaveBeenCalled();
    expect(authenticatedSupabase.__mocks.upload).not.toHaveBeenCalled();
    expect(serviceRoleSupabase.__mocks.upload).not.toHaveBeenCalled();
  });

  it("fails closed without signing when ready metadata contains a foreign path", async () => {
    const supabase = createSupabasePdfMock({
      existingDocument: {
        status: "ready",
        file_path: "foreign-tenant/foreign-project/private.pdf",
      },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const status = await getEstimatePdfStatus(VERSION_ID);

    expect(status).toEqual({
      status: "failed",
      last_error: "Chemin du document PDF non conforme.",
    });
    expect(supabase.__mocks.createSignedUrl).not.toHaveBeenCalled();
  });

  it.each(["manual", "send"] as const)(
    "refuses %s PDF generation for a retired estimate",
    async (triggeredBy) => {
      const { serviceRoleSupabase } = usePdfClients({ versionStatus: "draft", calcEngineVersion: 2 });

      await expect(generateEstimatePdfNow(VERSION_ID, { force: true, triggeredBy }))
        .rejects.toMatchObject({ status: 404 });

      expect(serviceRoleSupabase.rpc).not.toHaveBeenCalled();
      expect(renderToBuffer).not.toHaveBeenCalled();
    }
  );

  it("never marks a superseded publication as the current PDF", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("stale-pdf") as never);
    const { serviceRoleSupabase } = usePdfClients({
      publishError: {
        code: "40001",
        message: "ESTIMATE_PDF_GENERATION_SUPERSEDED",
      },
    });

    await expect(
      generateEstimatePdfNow(VERSION_ID, {
        force: true,
        triggeredBy: "manual",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "ESTIMATE_PDF_GENERATION_SUPERSEDED",
    });

    expect(serviceRoleSupabase.rpc).toHaveBeenLastCalledWith(
      "fail_estimate_pdf_generation",
      expect.objectContaining({ p_generation_token: GENERATION_TOKEN }),
    );
  });

  it("treats an existing immutable hash object as an idempotent upload", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("same-pdf") as never);
    const { serviceRoleSupabase } = usePdfClients({
      uploadError: {
        statusCode: "400",
        error: "Asset Already Exists",
        message: "The resource already exists",
      },
    });

    await expect(
      generateEstimatePdfNow(VERSION_ID, {
        force: true,
        triggeredBy: "manual",
      }),
    ).resolves.toMatchObject({ status: "ready" });

    expect(serviceRoleSupabase.rpc).toHaveBeenCalledWith(
      "publish_estimate_pdf_generation",
      expect.any(Object),
    );
  });

  it("marks document as failed when upload fails", async () => {
    const buffer = Buffer.from("pdf-binary");
    vi.mocked(renderToBuffer).mockResolvedValue(buffer as never);

    const { serviceRoleSupabase } = usePdfClients({
      uploadError: {
        statusCode: "404",
        error: "Bucket not found",
        message: "Bucket not found",
      },
    });

    await expect(
      generateEstimatePdfNow(VERSION_ID, {
        force: true,
      })
    ).rejects.toMatchObject({
      code: "PDF_GENERATION_FAILED",
      message: "Le stockage PDF n'est pas configure pour cet environnement.",
      details: {
        reason: "bucket_missing",
      },
    });

    expect(serviceRoleSupabase.rpc).toHaveBeenLastCalledWith(
      "fail_estimate_pdf_generation",
      expect.objectContaining({
        p_generation_token: GENERATION_TOKEN,
        p_error_message:
          "Le stockage PDF n'est pas configure pour cet environnement.",
      }),
    );
  });

  // A real CI upload failed behind a deliberately generic client message. The
  // specialist failure seam checks that diagnostics never retain provider payloads.
  it("records bounded Storage diagnostics without exposing the provider payload", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    const { serviceRoleSupabase } = usePdfClients({ uploadError: {
      name: "StorageApiError", status: 503, code: "InternalError",
      message: "private supplier contact and bearer credential", originalError: { authorization: "secret" },
    } });
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(generateEstimatePdfNow(VERSION_ID, { force: true }))
        .rejects.toMatchObject({ code: "PDF_GENERATION_FAILED", details: { reason: "storage_unavailable" } });
      expect(diagnostic).toHaveBeenCalledWith("estimate_pdf_storage_failure", {
        operation: "upload", reason: "storage_unavailable", httpStatus: 503,
        providerCode: "InternalError", errorType: "StorageApiError", bytes: 10,
        networkType: "other", networkCode: "other", networkKind: "other",
      });
      expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private supplier|bearer|authorization|secret/);
      expect(serviceRoleSupabase.rpc).toHaveBeenLastCalledWith("fail_estimate_pdf_generation",
        expect.objectContaining({ p_generation_token: GENERATION_TOKEN }));
    } finally { diagnostic.mockRestore(); }
  });

  it("diagnoses a wrapped network failure without logging its request or message", async () => {
    vi.mocked(renderToBuffer).mockResolvedValue(Buffer.from("pdf-binary") as never);
    usePdfClients({ uploadError: { name: "StorageUnknownError", originalError: Object.assign(new TypeError("fetch failed with private request"), {
      cause: { name: "SocketError", code: "UND_ERR_SOCKET", message: "secret authorization and contact", request: { bearer: "private" } },
    }) } });
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(generateEstimatePdfNow(VERSION_ID, { force: true })).rejects.toMatchObject({ code: "PDF_GENERATION_FAILED" });
      expect(diagnostic).toHaveBeenCalledWith("estimate_pdf_storage_failure", expect.objectContaining({
        errorType: "StorageUnknownError", networkType: "TypeError", networkCode: "UND_ERR_SOCKET", networkKind: "fetch_failed",
      }));
      expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/private|secret|authorization|contact|bearer/);
    } finally { diagnostic.mockRestore(); }
  });
});
