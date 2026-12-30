import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/affaires/intake-brief-server", () => ({ readAffaireBriefDraft: vi.fn() }));
vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentPreview: vi.fn() }));
vi.mock("@/lib/affaires/register-read-server", () => ({ fetchAffaireRegisterPage: vi.fn() }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readAffaireBriefDraft } from "@/lib/affaires/intake-brief-server";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { fetchAffaireRegisterPage } from "@/lib/affaires/register-read-server";
import { listAffaireDocuments, loadAffaireDocument, readAffaireBriefAndRegister } from "@/lib/assistant/affaire-reading-server";
import { AssistantToolError } from "@/lib/assistant/loop";
import { notFound } from "@/lib/http/api-response";

const AFFAIRE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOCUMENT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

/** A Supabase query that records its filters and answers with `result`. */
function recordingClient(result: { data: unknown; error: unknown }) {
  const filters: Array<[string, string, unknown]> = [];
  const query: Record<string, unknown> = {};
  for (const method of ["select", "order", "limit"]) query[method] = () => query;
  for (const method of ["eq", "is"]) query[method] = (column: string, value: unknown) => { filters.push([method, column, value]); return query; };
  query.maybeSingle = async () => result;
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  const from = vi.fn((table: string) => { void table; return query; });
  return { client: { from }, from, filters };
}

function grantAccess(client: unknown) {
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: client, userId: "director-1", tenantId: "tenant-1", tenantRole: "director" },
    project: { id: AFFAIRE, user_id: "owner-1" },
  } as never);
}

describe("the affaire's documents read by the assistant", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("refuses a document of another affaire before reading any of its bytes", async () => {
    const { client, filters } = recordingClient({ data: null, error: null });
    grantAccess(client);
    const read = loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT });
    await expect(read).rejects.toBeInstanceOf(AssistantToolError);
    await expect(read).rejects.toThrow("n'appartient pas à l'affaire de cette conversation");
    expect(requireAffaireAccess).toHaveBeenCalledWith(AFFAIRE, "read");
    // The lookup is bound to the conversation's affaire and tenant, not to the identifier alone.
    expect(filters).toEqual(expect.arrayContaining([["eq", "project_id", AFFAIRE], ["eq", "tenant_id", "tenant-1"], ["eq", "id", DOCUMENT]]));
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it("refuses every read once the member cannot read the affaire any more, without saying more", async () => {
    vi.mocked(requireAffaireAccess).mockRejectedValue(notFound("Affaire introuvable."));
    await expect(loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT })).rejects.toThrow("Vous n’avez pas accès aux pièces de cette affaire.");
    await expect(listAffaireDocuments(AFFAIRE)).rejects.toBeInstanceOf(AssistantToolError);
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it("distinguishes historical prices in the list and the requested document", async () => {
    const row = { id: DOCUMENT, file_name: "Historique.txt", mime_type: "text/plain", document_kind: "annexes",
      document_use: "reference_estimate", storage_path: "example.txt", size_bytes: 10, document_priority: "secondary" };
    grantAccess(recordingClient({ data: [row], error: null }).client);
    expect((await listAffaireDocuments(AFFAIRE)).pieces[0]).toMatchObject({ type: "Chiffrage de référence", principale: false });
    grantAccess(recordingClient({ data: row, error: null }).client);
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([1]), fileName: row.file_name, mimeType: row.mime_type });
    expect((await loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT })).type).toBe("Chiffrage de référence");
  });

  it("reads a document of the affaire through the dossier's own preview, with the member's rights", async () => {
    const { client } = recordingClient({ data: { id: DOCUMENT, file_name: "CCTP.pdf", mime_type: "application/pdf; charset=binary", document_kind: "cctp" }, error: null });
    grantAccess(client);
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([1, 2]), fileName: "CCTP.pdf", mimeType: "application/octet-stream" });
    const signal = new AbortController().signal;
    const document = await loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT, signal });
    // The member's Stop and the answer's time bound reach the download (storage or Drive).
    expect(readAffaireDocumentPreview).toHaveBeenCalledWith(AFFAIRE, DOCUMENT, true, signal);
    // The mock answers the transcription read with the piece's row, which does not read as one: none is sent.
    expect(document).toEqual({ documentId: DOCUMENT, fileName: "CCTP.pdf", type: "CCTP", mimeType: "application/pdf", charset: "binary",
      bytes: new Uint8Array([1, 2]), transcription: null });
  });

  it("reads the piece's automatic transcription with the member's rights, and gives its pages with their content's hash", async () => {
    const piece = { id: DOCUMENT, file_name: "scan.png", mime_type: "image/png", document_kind: "annexes" };
    const stored = { source_sha256: "a".repeat(64), status: "partial", pages: [{ page: 1, text: "Tube DN20", illegible: 0 }], pages_needed: 2,
      pages_skipped: 0, model: "gpt-6.1-terra", reasoning_effort: "high", error_code: "AI_QUOTA", updated_at: "2026-11-15T10:00:00.000Z" };
    const filters: Array<[string, string, unknown]> = [];
    const from = vi.fn((table: string) => {
      const query: Record<string, unknown> = {};
      query.select = () => query;
      for (const method of ["eq", "is"]) query[method] = (column: string, value: unknown) => { filters.push([table, column, value]); return query; };
      query.maybeSingle = async () => ({ data: table === "affaire_intake_document_transcriptions" ? stored : piece, error: null });
      return query;
    });
    grantAccess({ from });
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([1]), fileName: "scan.png", mimeType: "image/png" });
    const document = await loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT });
    expect(document.transcription).toEqual({ sourceSha256: "a".repeat(64), pages: [{ page: 1, text: "Tube DN20", illegible: 0 }] });
    expect(filters).toEqual(expect.arrayContaining([["affaire_intake_document_transcriptions", "tenant_id", "tenant-1"],
      ["affaire_intake_document_transcriptions", "document_id", DOCUMENT]]));
  });

  it("keeps the stored charset of a text document, so that its text is decoded as written", async () => {
    const { client } = recordingClient({ data: { id: DOCUMENT, file_name: "DPGF.csv", mime_type: "text/csv; charset=\"windows-1252\"", document_kind: "dpgf" }, error: null });
    grantAccess(client);
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([0x65]), fileName: "DPGF.csv", mimeType: "application/octet-stream" });
    const document = await loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT });
    expect(document).toMatchObject({ mimeType: "text/csv", charset: "windows-1252" });
  });

  it("refuses a format it does not read before fetching any of its bytes", async () => {
    const { client } = recordingClient({ data: { id: DOCUMENT, file_name: "DPGF.xlsx", mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_kind: "dpgf" }, error: null });
    grantAccess(client);
    await expect(loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT })).rejects.toThrow("pas encore lu");
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it.each([
    ["CCTP.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["DPGF.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["Plan.dwg", "application/acad"],
  ])("refuses %s before fetching any of its bytes", async (fileName, mimeType) => {
    const { client } = recordingClient({ data: { id: DOCUMENT, file_name: fileName, mime_type: mimeType, document_kind: "annexes" }, error: null });
    grantAccess(client);
    await expect(loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT })).rejects.toThrow("pas encore lu");
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  });

  it("downloads a document once for the three ranges an answer reads of it, checking access every time", async () => {
    const { client, from } = recordingClient({ data: { id: DOCUMENT, file_name: "Plans.pdf", mime_type: "application/pdf", document_kind: "plans" }, error: null });
    grantAccess(client);
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), fileName: "Plans.pdf", mimeType: "application/octet-stream" });
    const cache = new Map();
    for (let read = 0; read < 3; read += 1) {
      expect((await loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT, cache })).bytes).toEqual(new Uint8Array([1, 2, 3]));
    }
    expect(readAffaireDocumentPreview).toHaveBeenCalledTimes(1);
    expect(requireAffaireAccess).toHaveBeenCalledTimes(3);
    expect(from.mock.calls.filter(([table]) => table === "affaire_intake_documents")).toHaveLength(3);
  });

  it("keeps only the document read last: going back to an earlier one downloads it again", async () => {
    const OTHER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const rows = { [DOCUMENT]: "Plans.pdf", [OTHER]: "CCTP.pdf" };
    let asked = DOCUMENT;
    const query: Record<string, unknown> = {};
    for (const method of ["select", "is"]) query[method] = () => query;
    query.eq = (column: string, value: string) => { if (column === "id") asked = value; return query; };
    query.maybeSingle = async () => ({ data: { id: asked, file_name: rows[asked as keyof typeof rows], mime_type: "application/pdf", document_kind: "plans" }, error: null });
    grantAccess({ from: () => query });
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([1]), fileName: "x.pdf", mimeType: "application/octet-stream" });
    const cache = new Map();
    for (const documentId of [DOCUMENT, DOCUMENT, OTHER, DOCUMENT]) await loadAffaireDocument({ projectId: AFFAIRE, documentId, cache });
    expect(vi.mocked(readAffaireDocumentPreview).mock.calls.map((call) => call[1])).toEqual([DOCUMENT, OTHER, DOCUMENT]);
    expect(cache.size).toBe(1);
  });

  it("refuses a document already downloaded by this answer once access to the affaire is lost", async () => {
    const { client } = recordingClient({ data: { id: DOCUMENT, file_name: "Plans.pdf", mime_type: "application/pdf", document_kind: "plans" }, error: null });
    grantAccess(client);
    vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ bytes: new Uint8Array([1]), fileName: "Plans.pdf", mimeType: "application/octet-stream" });
    const cache = new Map();
    await loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT, cache });
    vi.mocked(requireAffaireAccess).mockRejectedValue(notFound("Affaire introuvable."));
    await expect(loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT, cache })).rejects.toThrow("Vous n’avez pas accès aux pièces de cette affaire.");
    expect(readAffaireDocumentPreview).toHaveBeenCalledTimes(1);
  });

  it("refuses the list, a read, the brief and the register before any of their sources once access is lost", async () => {
    vi.mocked(requireAffaireAccess).mockRejectedValue(notFound("Affaire introuvable."));
    await expect(listAffaireDocuments(AFFAIRE)).rejects.toBeInstanceOf(AssistantToolError);
    await expect(loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT })).rejects.toBeInstanceOf(AssistantToolError);
    await expect(readAffaireBriefAndRegister(AFFAIRE)).rejects.toBeInstanceOf(AssistantToolError);
    expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
    expect(readAffaireBriefDraft).not.toHaveBeenCalled();
    expect(fetchAffaireRegisterPage).not.toHaveBeenCalled();
  });

  it("tells a dossier refusal (gone, too large) to the model as it is worded", async () => {
    const { client } = recordingClient({ data: { id: DOCUMENT, file_name: "CCTP.pdf", mime_type: "application/pdf", document_kind: "cctp" }, error: null });
    grantAccess(client);
    vi.mocked(readAffaireDocumentPreview).mockRejectedValue(notFound("Le fichier n’est plus disponible. Actualisez le dossier."));
    await expect(loadAffaireDocument({ projectId: AFFAIRE, documentId: DOCUMENT })).rejects.toThrow("Le fichier n’est plus disponible.");
  });

  it("lists the affaire's available documents with their type, principal ones first", async () => {
    const { client, filters } = recordingClient({ data: [
      { id: "d-2", file_name: "Plan RDC.pdf", mime_type: "application/octet-stream", size_bytes: 2_000_000, document_kind: "plans", document_priority: "secondary", storage_path: "p/d-2" },
      { id: "d-5", file_name: "Perdu.pdf", mime_type: "application/pdf", size_bytes: 1_000, document_kind: "cctp", document_priority: "primary", storage_path: null, drive_file_id: null },
      { id: "d-1", file_name: "CCTP.pdf", mime_type: "application/pdf", size_bytes: 500_000, document_kind: "cctp", document_priority: "primary", storage_path: null, drive_file_id: "drive-1" },
      { id: "d-3", file_name: "DPGF.xlsx", mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size_bytes: 40_000, document_kind: "dpgf", document_priority: "primary", storage_path: "p/d-3" },
      { id: "d-4", file_name: "Courrier.eml", mime_type: "message/rfc822", size_bytes: 3_000, document_kind: "emails", document_priority: "secondary", storage_path: "p/d-4" },
    ], error: null });
    grantAccess(client);
    const listed = await listAffaireDocuments(AFFAIRE);
    expect(filters).toEqual(expect.arrayContaining([
      ["eq", "project_id", AFFAIRE], ["eq", "tenant_id", "tenant-1"], ["eq", "upload_status", "uploaded"], ["is", "deleted_at", null], ["is", "deletion_token", null],
    ]));
    expect(listed).toEqual({ pieces: [
      { id: "d-1", nom: "CCTP.pdf", type: "CCTP", principale: true, pages: null, lisible: true, taille_ko: 488 },
      { id: "d-3", nom: "DPGF.xlsx", type: "DPGF", principale: true, pages: null, lisible: false, taille_ko: 39 },
      { id: "d-2", nom: "Plan RDC.pdf", type: "Plans", principale: false, pages: null, lisible: true, taille_ko: 1953 },
      { id: "d-4", nom: "Courrier.eml", type: "Emails / courriers", principale: false, pages: null, lisible: true, taille_ko: 3 },
    ] });
  });

  it("gives the brief and the open points of the register, in short", async () => {
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: {}, project: { id: AFFAIRE } } as never);
    vi.mocked(readAffaireBriefDraft).mockResolvedValue({
      status: "confirme", summary: "Rénovation chaufferie", projectObject: "Chaufferie gaz", scope: ["Production"], lots: ["CVC"],
      receivedPieces: ["CCTP"], assumptions: [], vigilancePoints: ["Accès toiture"], missingElements: ["Plans"],
      sources: [], uploadId: null, lastGeneratedAt: null, confirmedAt: "2026-11-01T10:00:00.000Z",
    });
    vi.mocked(fetchAffaireRegisterPage).mockResolvedValue({
      items: [{ id: "r-1", kind: "question", code: "Q1", text: "Type de chaudière ?", severity: "critical", status: "open",
        scopeLabel: "Lot CVC", sourceFileName: "CCTP.pdf", sourceDocumentId: DOCUMENT, history: [] }],
      nextCursor: "next", summary: { openQuestionsCount: 1 },
    } as never);
    const read = await readAffaireBriefAndRegister(AFFAIRE);
    expect(fetchAffaireRegisterPage).toHaveBeenCalledWith(expect.objectContaining({ projectId: AFFAIRE }));
    expect(read).toEqual({
      brief: { statut: "confirme", resume: "1 pièce reçue\nLots concernés · CVC", objet: "Chaufferie gaz", perimetre: ["Production"], lots: ["CVC"],
        pieces_recues: ["CCTP"], hypotheses: [], points_de_vigilance: ["Accès toiture"], elements_manquants: ["Plans"], confirme_le: "2026-11-01T10:00:00.000Z" },
      registre: {
        entrees: [{ id: "r-1", type: "question", code: "Q1", texte: "Type de chaudière ?", gravite: "critical", statut: "open", portee: "Lot CVC",
          piece_source: "CCTP.pdf", piece_source_id: DOCUMENT }],
        autres_entrees: true,
      },
    });
  });
});
