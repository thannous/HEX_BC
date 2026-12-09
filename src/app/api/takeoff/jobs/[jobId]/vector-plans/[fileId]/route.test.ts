import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { notFound } from "@/lib/http/api-error";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { createSupabaseFake, M3_PLAN_SET_ID, M3_PROJECT_ID, M3_TENANT_ID } from "@/lib/takeoff/metre-m3.test-utils";
import { buildPlanFileStoragePath } from "@/lib/takeoff/plan-file-display-name";
import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot, takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { parseTakeoffRequestManifest } from "@/lib/takeoff/request-activity";

import { GET } from "./route";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(), getTakeoffJobDetailByIdOrThrow: vi.fn() }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentPreview: vi.fn() }));
vi.mock("@/lib/takeoff/request-activity", async (original) => ({
  ...await original<typeof import("@/lib/takeoff/request-activity")>(), parseTakeoffRequestManifest: vi.fn(),
}));

// The attested plan's bytes route: the attested SHA-256 is the entity tag, the browser keeps the bytes and asks again at
// each use. A copy that is current gets 304 once the member's rights are checked, without reading Storage; a member who
// lost access is refused as before, whatever tag they send. Fictional plan and identifiers.

const JOB_ID = "aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_ID = "bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb";
const DECISION_ID = "cccccccc-3333-4ccc-8ccc-cccccccccccc";
const DOCUMENT_ID = "dddddddd-4444-4ddd-8ddd-dddddddddddd";
const BYTES = new TextEncoder().encode("%PDF-1.4 plan fictif");
const SHA = createHash("sha256").update(BYTES).digest("hex");
const TAG = `"${SHA}"`;
const FILE_PATH = buildPlanFileStoragePath({ tenantId: M3_TENANT_ID, setId: M3_PLAN_SET_ID, fileId: FILE_ID, fileName: "plan-fictif.pdf" });

function snapshot() {
  const preparation = createEmptyTakeoffPreparation();
  preparation.objective = "extract_quantities";
  preparation.objective_confirmed = true;
  preparation.scope.inclusions = ["Plan fictif"];
  preparation.scope.confirmed = true;
  preparation.conventions.unit = "u";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  preparation.sources = [takeoffPreparationSourceSchema.parse({
    document_id: FILE_ID, document_name: "plan-fictif.pdf", kind: "plan", revision: "A", source_version: "fixture",
    pages: [], active: true, confirmed: true, plan_set_id: M3_PLAN_SET_ID, file_path: FILE_PATH, content_hash: SHA,
  })];
  return createTakeoffPreparationSnapshot({ preparation, confirmedBy: "11111111-1111-4111-8111-111111111111",
    confirmedAt: "2026-11-21T00:00:00.000Z", revision: 1 });
}

let session: ReturnType<typeof createSupabaseFake>;
let service: ReturnType<typeof createSupabaseFake>;
let copyReadable: boolean;
let attestedJob: boolean;

beforeEach(() => {
  vi.clearAllMocks();
  copyReadable = true;
  attestedJob = true;
  session = createSupabaseFake({ tables: {
    takeoff_jobs: () => ({ data: attestedJob
      ? { plan_set_id: M3_PLAN_SET_ID, preparation_snapshot: snapshot(), estimate_version_id: null } : null, error: null }),
    plan_files: () => ({ data: copyReadable ? { file_path: FILE_PATH, file_name: "plan-fictif.pdf" } : null, error: null }),
    takeoff_find_decisions: () => ({ data: { intake_document_id: DOCUMENT_ID }, error: null }),
  } });
  service = createSupabaseFake({
    tables: {
      audit_logs: () => ({ data: { after_data: { metadata: {
        project_id: M3_PROJECT_ID, launch_request_id: "eeeeeeee-5555-4eee-8eee-eeeeeeeeeeee", launch_unit_key: "unit" } } }, error: null }),
      takeoff_launch_requests: () => ({ data: { manifest: {} }, error: null }),
    },
    storage: { [PLAN_FILES_BUCKET]: (call) => call.method === "info"
      ? { data: { size: BYTES.byteLength }, error: null } : { data: new Blob([BYTES as BlobPart]), error: null } },
  });
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID } as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { supabase: session.client, tenantId: M3_TENANT_ID },
    project: { id: M3_PROJECT_ID } } as never);
  vi.mocked(parseTakeoffRequestManifest).mockReturnValue({ units: [{ key: "unit", plans: ["plan"] }],
    plans: new Map([["plan", { contentSha256: SHA, planFileId: FILE_ID, logicalId: DOCUMENT_ID, documentId: DOCUMENT_ID }]]) } as never);
  vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ mimeType: "application/pdf", bytes: Buffer.from(BYTES) } as never);
});

function get(headers: Record<string, string> = {}, query = "") {
  return GET(new Request(`http://localhost/api/takeoff/jobs/${JOB_ID}/vector-plans/${FILE_ID}${query}`, { headers }),
    { params: Promise.resolve({ jobId: JOB_ID, fileId: FILE_ID }) });
}
const storageReads = () => service.storageCalls.map((call) => call.method);

describe("GET attested plan bytes", () => {
  it("serves the verified bytes with the attested digest as entity tag, to be asked again at each use", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(TAG);
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
    expect(storageReads()).toEqual(["info", "download"]);
  });

  it.each([TAG, `W/${TAG}`, `"autre", ${TAG}`, "*"])("answers 304 to « %s » once the rights are checked, without reading Storage",
    async (ifNoneMatch) => {
      const response = await get({ "if-none-match": ifNoneMatch });
      expect(response.status).toBe(304);
      expect(response.headers.get("etag")).toBe(TAG);
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(await response.text()).toBe("");
      expect(session.tablesTouched).toEqual(expect.arrayContaining(["takeoff_jobs", "plan_files"]));
      expect(storageReads()).toEqual([]);
    });

  it("serves the bytes again to a copy of other bytes", async () => {
    const response = await get({ "if-none-match": `"${"0".repeat(64)}"` });
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it("refuses a member who lost access as before, whatever copy they hold, without reading Storage", async () => {
    copyReadable = false;
    const before = await get();
    const withTag = await get({ "if-none-match": TAG });
    expect(withTag.status).toBe(404);
    expect(await withTag.json()).toEqual(await before.json());
    attestedJob = false;
    expect((await get({ "if-none-match": TAG })).status).toBe(404);
    expect(storageReads()).toEqual([]);
  });
});

describe("GET a dismissed find's dossier plan", () => {
  const dossier = `?projectId=${M3_PROJECT_ID}&decisionId=${DECISION_ID}`;
  beforeEach(() => { attestedJob = false; });

  it("serves the dossier's bytes with the digest the launch recorded, then 304 without reading the document", async () => {
    const response = await get({}, dossier);
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(TAG);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
    vi.mocked(readAffaireDocumentPreview).mockClear();
    const again = await get({ "if-none-match": TAG }, dossier);
    expect(again.status).toBe(304);
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it("refuses a member without access to the affaire before any 304", async () => {
    vi.mocked(requireAffaireAccess).mockRejectedValue(notFound("Affaire introuvable."));
    const response = await get({ "if-none-match": TAG }, dossier);
    expect(response.status).toBe(404);
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });
});
