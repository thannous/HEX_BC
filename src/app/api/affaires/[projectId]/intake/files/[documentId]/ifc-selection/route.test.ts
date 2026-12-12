import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { createEmptyAffaireIntakeExtractedMetadata, intakeDocumentSourceMetadata, normalizeAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { GET, PATCH } from "./route";

vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentPreview: vi.fn() }));

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const documentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const context = { params: Promise.resolve({ projectId, documentId }) };
const url = "https://exemple.test/api/affaires";
const updatedAt = "2026-01-08T10:00:00.000+00:00";
const next = "2026-01-08T10:00:01.000+00:00";
const bytes = new TextEncoder().encode("Maquette fictive");
const selection = { sha256: sha256Hex(bytes), catalogue: "a".repeat(64), mask: "10001" };
const change = { updatedAt, selection };
const metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), coverHint: "plans" as const };
const doc = { file_name: "Atelier.IFC", content_sha256: selection.sha256, classification_status: "classified",
  drive_file_id: null, updated_at: updatedAt, extracted_metadata: metadata };

function access(row: unknown = doc, updated: unknown = { updated_at: next }) {
  const mock = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValueOnce({ data: row }).mockResolvedValueOnce({ data: updated }),
  };
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { tenantId: "tenant", supabase: { from: () => mock } }, project: { id: projectId },
  } as never);
  return mock;
}

function patch(payload: unknown = change, origin = "https://exemple.test") {
  return PATCH(new Request(url, { method: "PATCH", headers: { "content-type": "application/json", host: "exemple.test", origin },
    body: JSON.stringify(payload) }), context);
}

beforeEach(() => vi.resetAllMocks());

describe("choix des réseaux du document", () => {
  it("restitue le choix en lecture seule et le conserve lors du reclassement", async () => {
    const extracted_metadata = { ...metadata, ifcSelection: selection };
    const db = access({ ...doc, extracted_metadata });
    const response = await GET(new Request(url), context);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ ok: true, data: change });
    expect(requireAffaireAccess).toHaveBeenCalledWith(projectId, "read");
    expect(db.update).not.toHaveBeenCalled();
    expect(intakeDocumentSourceMetadata(normalizeAffaireIntakeExtractedMetadata(extracted_metadata))).toMatchObject({ ifcSelection: selection });
  });

  it("modifie uniquement la sélection avec les droits de l’affaire et la version lue", async () => {
    const db = access();
    const response = await patch();
    expect(await response.json()).toEqual({ ok: true, data: { updatedAt: next, selection } });
    expect(requireAffaireAccess).toHaveBeenCalledWith(projectId, "write");
    expect(db.update).toHaveBeenCalledWith({ extracted_metadata: { ...metadata, ifcSelection: selection } });
    expect(db.eq.mock.calls.slice(-6)).toEqual([
      ["tenant_id", "tenant"], ["project_id", projectId], ["id", documentId], ["upload_status", "uploaded"],
      ["classification_status", "classified"], ["updated_at", updatedAt],
    ]);
    expect(db.is.mock.calls.slice(-2)).toEqual([["deleted_at", null], ["deletion_token", null]]);
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it("refuse un document absent, non IFC, altéré, en cours de classement ou de version différente", async () => {
    for (const [row, status] of [
      [null, 404], [{ ...doc, file_name: "Plan.pdf" }, 400], [{ ...doc, content_sha256: "f".repeat(64) }, 409],
      [{ ...doc, classification_status: "processing" }, 409], [{ ...doc, updated_at: next }, 409],
      [{ ...doc, extracted_metadata: { ...metadata, inattendu: true } }, 409],
    ] as const) {
      const db = access(row);
      expect((await patch()).status).toBe(status);
      expect(db.update).not.toHaveBeenCalled();
    }
  });

  it("refuse un enregistrement concurrent intervenu entre lecture et écriture", async () => {
    access(doc, null);
    expect((await patch()).status).toBe(409);
  });

  it("vérifie les octets d’une pièce liée avant d’y associer un choix", async () => {
    const db = access({ ...doc, drive_file_id: "fictif" });
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ fileName: "Atelier.ifc", mimeType: "application/octet-stream", bytes: new Uint8Array(4) });
    expect((await patch()).status).toBe(409);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("refuse les requêtes tierces, les masques invalides et les corps trop grands avant tout accès", async () => {
    expect((await patch(change, "https://autre.test")).status).toBe(400);
    for (const mask of ["", "2", "1".repeat(8193)]) {
      expect((await patch({ updatedAt, selection: { ...selection, mask } })).status).toBe(400);
    }
    expect((await patch({ ...change, names: ["A"] })).status).toBe(400);
    expect((await patch("0".repeat(13000))).status).toBe(413);
    expect(requireAffaireAccess).not.toHaveBeenCalled();
  });
});
