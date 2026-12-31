import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/affaires/google-drive/content", () => ({ readLinkedDriveDocument: vi.fn() }));

import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { GET } from "@/app/api/affaires/[projectId]/intake/files/[documentId]/preview/route";
import { readLinkedDriveDocument } from "@/lib/affaires/google-drive/content";

const AFFAIRE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOCUMENT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PDF = new TextEncoder().encode("%PDF-1.7 fictif");

/** A dossier piece stored with `mimeType`, readable by the member. */
function storedPiece(fileName: string, mimeType: string | null, drive = false) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is"]) query[method] = () => query;
  query.maybeSingle = async () => ({
    data: { tenant_id: "tenant-1", file_name: fileName, mime_type: mimeType, size_bytes: PDF.byteLength, storage_path: drive ? null : "tenant-1/piece", drive_connection_id: drive ? "account" : null, drive_file_id: drive ? "drive-id" : null },
    error: null,
  });
  const download = vi.fn(async () => ({ data: new Blob([PDF]), error: null }));
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: { from: () => query, storage: { from: () => ({ download }) } }, tenantId: "tenant-1" },
    project: { id: AFFAIRE },
  } as never);
  return { download };
}

describe("the dossier's document preview", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("declines the Office preview of a PDF without copying the stored bytes", async () => {
    const { download } = storedPiece("Schéma.pdf", "application/pdf");
    const file = new Blob([PDF]);
    const materialize = vi.spyOn(file, "arrayBuffer");
    download.mockResolvedValueOnce({ data: file, error: null });
    const request = new Request("http://localhost/page?preview=office", { headers: { "X-MergeOne-DCE": "1" } });
    const response = await GET(request, { params: Promise.resolve({ projectId: AFFAIRE, documentId: DOCUMENT }) });
    expect(response.status).toBe(400);
    expect(requireAffaireAccess).toHaveBeenCalledWith(AFFAIRE, "read");
    expect(materialize).not.toHaveBeenCalled();
  });

  it("keeps the HTTP response private and streams the checked Blob without making an ArrayBuffer", async () => {
    const { download } = storedPiece("Schéma d'étage.pdf", "application/pdf");
    const file = new Blob([PDF]);
    const materialize = vi.spyOn(file, "arrayBuffer");
    download.mockResolvedValueOnce({ data: file, error: null });
    const request = new Request("http://localhost/page");
    const response = await GET(request, { params: Promise.resolve({ projectId: AFFAIRE, documentId: DOCUMENT }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Length")).toBe(String(PDF.length));
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toContain("Sch%C3%A9ma%20d%27%C3%A9tage.pdf");
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(download).toHaveBeenCalledWith("tenant-1/piece", undefined, { signal: request.signal });
    expect(materialize).not.toHaveBeenCalled();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
  });

  it("keeps the byte range and download headers for linked Drive revisions", async () => {
    storedPiece("Schéma.pdf", "application/pdf", true);
    const bytes = new Uint8Array(65_539).fill(42).subarray(1, 65_538);
    bytes[0] = 77;
    bytes[65_536] = 16;
    vi.mocked(readLinkedDriveDocument).mockResolvedValueOnce({ bytes } as never);
    const request = new Request("http://localhost/doc?download=1");
    const response = await GET(request, { params: Promise.resolve({ projectId: AFFAIRE, documentId: DOCUMENT }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(response.headers.get("Content-Length")).toBe("65537");
    expect(readLinkedDriveDocument).toHaveBeenCalledWith(expect.objectContaining({ drive_file_id: "drive-id" }), request.signal);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.value?.length).toBe(65_536);
    expect(Buffer.compare(first.value!, bytes.subarray(0, 65_536))).toBe(0);
    expect((await reader.read()).value).toEqual(new Uint8Array([16]));
    expect((await reader.read()).done).toBe(true);

    vi.mocked(readLinkedDriveDocument).mockResolvedValueOnce({ bytes } as never);
    const second = await GET(request, { params: Promise.resolve({ projectId: AFFAIRE, documentId: DOCUMENT }) });
    const partial = second.body!.getReader();
    expect((await partial.read()).value?.length).toBe(65_536);
    await partial.cancel();
    expect((await partial.read()).done).toBe(true);
  });

  it.each([0, 50 * 1024 * 1024 + 1])("rejects a stored size of %i before streaming", async size => {
    const { download } = storedPiece("Schéma.pdf", "application/pdf");
    const file = new Blob();
    Object.defineProperty(file, "size", { value: size });
    download.mockResolvedValueOnce({ data: file, error: null });
    const response = await GET(new Request("http://localhost/page"), {
      params: Promise.resolve({ projectId: AFFAIRE, documentId: DOCUMENT }),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  // The assistant reads such a PDF from its name and cites its pages: the citation's link must open it.
  it.each([null, "application/octet-stream", "application/octet-stream; charset=binary"])("opens a PDF stored with the type %s, from its name", async (mimeType) => {
    storedPiece("CCTP lot plomberie.PDF", mimeType);
    const preview = await readAffaireDocumentPreview(AFFAIRE, DOCUMENT, false);
    expect(preview.mimeType).toBe("application/pdf");
    expect(preview.bytes).toEqual(PDF);
  });

  it("keeps refusing inline a piece whose name gives no previewable format, before reading it", async () => {
    const { download } = storedPiece("Plan RDC.dwg", "application/octet-stream");
    await expect(readAffaireDocumentPreview(AFFAIRE, DOCUMENT, false)).rejects.toThrow("L'aperçu de ce format n'est pas disponible");
    expect(download).not.toHaveBeenCalled();
  });

  it("keeps the stored type when there is one, whatever the name says", async () => {
    storedPiece("notes.pdf", "text/plain");
    expect((await readAffaireDocumentPreview(AFFAIRE, DOCUMENT, false)).mimeType).toBe("text/plain");
  });
});

it.each([["Piece.EML", "application/octet-stream"], ["courriel", "message/rfc822; charset=utf-8"]])("protects the original mail %s and enforces a separate reading limit", async (name, type) => {
  const { download } = storedPiece(name, type);
  const request = new Request("http://localhost/page");
  const params = Promise.resolve({ projectId: AFFAIRE, documentId: DOCUMENT });
  const response = await GET(request, { params });
  expect(requireAffaireAccess).toHaveBeenCalledWith(AFFAIRE, "read");
  expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
  expect(response.headers.get("content-type")).toBe("message/rfc822");
  expect(response.headers.get("cache-control")).toContain("no-store");
  const large = new Blob();
  Object.defineProperty(large, "size", { value: 17 * 1024 ** 2 });
  download.mockResolvedValue({ data: large, error: null });
  await expect(readAffaireDocumentPreview(AFFAIRE, DOCUMENT, false)).rejects.toThrow("16 Mo");
  const original = await GET(new Request("http://localhost/page?download=1"), { params });
  expect(original.status).toBe(200);
  expect(original.headers.get("content-type")).toBe("application/octet-stream");
});
