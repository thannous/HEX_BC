import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { forbidden } from "@/lib/http/api-response";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { GET, PATCH } from "./route";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentPreview: vi.fn() }));

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const documentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const context = { params: Promise.resolve({ projectId, documentId }) };
const url = "https://exemple.test/api/affaires";
const bytes = new TextEncoder().encode("Maquette fictive");
const selection = { sha256: sha256Hex(bytes), catalogue: "a".repeat(64), mask: "10001" };
const change = { revision: 0, selection };
const doc = { id: documentId, upload_id: "depot", created_at: "2026-03-04", file_name: "Atelier.IFC",
  storage_path: "atelier", content_sha256: selection.sha256, drive_file_id: null };

function access(row: unknown = doc) {
  const mock = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    update: vi.fn(), rpc: vi.fn().mockResolvedValue({ data: true }), maybeSingle: vi.fn().mockResolvedValue({ data: row }),
    list: vi.fn().mockResolvedValue({ data: [] }), download: vi.fn(), upload: vi.fn().mockResolvedValue({ error: null }),
  };
  vi.mocked(createServiceRoleClient).mockReturnValue({ storage: { from: () => mock } } as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { tenantId: "tenant", supabase: { from: () => mock, rpc: mock.rpc } }, project: { id: projectId },
  } as never);
  return mock;
}

function patch(payload: unknown = change, origin = "https://exemple.test") {
  return PATCH(new Request(url, { method: "PATCH", headers: { "content-type": "application/json", host: "exemple.test", origin },
    body: JSON.stringify(payload) }), context);
}

beforeEach(() => vi.resetAllMocks());

describe("choix des réseaux du document", () => {
  it("restitue le dernier choix du document en lecture seule", async () => {
    const db = access();
    db.list.mockResolvedValue({ data: [{ name: "000000007" }] });
    db.download.mockResolvedValue({ data: new Blob([JSON.stringify(selection)]) });
    const response = await GET(new Request(url), context);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ ok: true, data: { revision: 7, selection } });
    expect(requireAffaireAccess).toHaveBeenCalledWith(projectId, "read");
    expect(db.list).toHaveBeenCalledWith(expect.stringMatching(/^ifc-choices-v1\/[a-f0-9]{64}$/), { limit: 1, sortBy: { column: "name", order: "desc" } });
    expect(db.upload).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("conserve le choix à part sans toucher au brief ni au classement, même en cas de réessai", async () => {
    const db = access();
    const response = await patch();
    expect(await response.json()).toEqual({ ok: true, data: { revision: 1, selection } });
    expect(requireAffaireAccess).toHaveBeenCalledWith(projectId, "write");
    const checks = [["estimate_projects.is_archived", false], ["tenant_id", "tenant"], ["project_id", projectId], ["id", documentId], ["upload_status", "uploaded"]];
    expect(db.eq.mock.calls).toEqual([...checks, ...checks]);
    expect(db.is.mock.calls.slice(-2)).toEqual([["deleted_at", null], ["deletion_token", null]]);
    expect(db.rpc).toHaveBeenCalledWith("can_access_affaire_intake_project", { p_project_id: projectId, p_tenant_id: "tenant" });
    expect(db.upload).toHaveBeenCalledWith(expect.stringMatching(/^[^/]+\/[a-f0-9]{64}\/000000001$/),
      Buffer.from(JSON.stringify(selection)), expect.objectContaining({ upsert: false }));
    db.list.mockResolvedValue({ data: [{ name: "000000001" }] });
    db.download.mockResolvedValue({ data: new Blob([JSON.stringify(selection)]) });
    expect((await patch()).status).toBe(200);
    expect(db.upload).toHaveBeenCalledTimes(1);
    expect(db.update).not.toHaveBeenCalled();
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it("ne lit aucun fichier hors du périmètre autorisé", async () => {
    access();
    vi.mocked(requireAffaireAccess).mockRejectedValueOnce(forbidden("Lecture seule."));
    expect((await patch()).status).toBe(403);
    for (const [row, status] of [[null, 404], [{ ...doc, storage_path: null }, 404], [{ ...doc, file_name: "Plan.pdf" }, 400]] as const) {
      access(row);
      expect((await patch()).status).toBe(status);
    }
    expect(createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("refuse des octets ou une révision différents", async () => {
    const stale = access({ ...doc, content_sha256: "f".repeat(64) });
    expect((await patch()).status).toBe(409);
    expect(stale.upload).not.toHaveBeenCalled();
    const db = access();
    expect((await patch({ revision: 1, selection })).status).toBe(409);
    expect(db.upload).not.toHaveBeenCalled();
  });

  it("revérifie les droits et la pièce après le téléchargement", async () => {
    const linked = { ...doc, drive_file_id: "fictif" };
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes, fileName: "Atelier.IFC", mimeType: "application/octet-stream" });
    const lost = access(linked);
    lost.rpc.mockResolvedValue({ data: false });
    expect((await patch()).status).toBe(403);
    expect(lost.upload).not.toHaveBeenCalled();
    const removed = access(linked);
    removed.maybeSingle.mockResolvedValueOnce({ data: linked }).mockResolvedValueOnce({ data: null });
    expect((await patch()).status).toBe(409);
    expect(removed.upload).not.toHaveBeenCalled();
  });

  it("refuse un enregistrement concurrent intervenu entre lecture et écriture", async () => {
    const db = access();
    db.list.mockResolvedValueOnce({ data: [] }).mockResolvedValue({ data: [{ name: "000000001" }] });
    db.upload.mockResolvedValue({ error: new Error("Conflit") });
    db.download.mockResolvedValue({ data: new Blob([JSON.stringify({ ...selection, mask: "01000" })]) });
    expect((await patch()).status).toBe(409);
    expect(db.upload).toHaveBeenCalledTimes(1);
  });

  it("vérifie les octets d’une pièce liée avant d’y associer un choix", async () => {
    const db = access({ ...doc, drive_file_id: "fictif" });
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ fileName: "Atelier.ifc", mimeType: "application/octet-stream", bytes: new Uint8Array(4) });
    expect((await patch()).status).toBe(409);
    expect(db.upload).not.toHaveBeenCalled();
  });

  it("refuse les requêtes tierces, les masques invalides et les corps trop grands avant tout accès", async () => {
    expect((await patch(change, "https://autre.test")).status).toBe(400);
    for (const mask of ["", "2", "1".repeat(8193)]) {
      expect((await patch({ revision: 0, selection: { ...selection, mask } })).status).toBe(400);
    }
    expect((await patch({ ...change, names: ["A"] })).status).toBe(400);
    expect((await patch("0".repeat(13000))).status).toBe(413);
    expect(requireAffaireAccess).not.toHaveBeenCalled();
  });
});
