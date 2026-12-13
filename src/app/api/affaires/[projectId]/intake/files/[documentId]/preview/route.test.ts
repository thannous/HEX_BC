import { beforeEach, expect, it, vi } from "vitest";
import { readAffaireDocumentSource } from "@/lib/affaires/intake-document-preview";
import { readDceWorkbook } from "@/lib/affaires/dce-workbook";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
import { GET } from "./route";

vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentSource: vi.fn() }));
vi.mock("@/lib/affaires/dce-workbook", () => ({ readDceWorkbook: vi.fn() }));
vi.mock("@/lib/spreadsheet-workbook-parse-pool", () => ({ acquireWorkbookParseSlot: vi.fn() }));
const projectId = "11111111-1111-4111-8111-111111111111";
const documentId = "22222222-2222-4222-8222-222222222222";
const params = Promise.resolve({ projectId, documentId });
const url = "https://app.test/preview?preview=office&sheet=";
const headers = { "X-MergeOne-DCE": "1" };
const release = vi.fn();
const sheet = { kind: "excel", sheets: ["DPGF", "Postes", "Tubes"], truncated: false, rows: [], columns: [] } as const;
const file = { content: new Uint8Array([5, 6]), byteLength: 2, fileName: "Bordereau.xlsx", mimeType: "application/octet-stream" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(acquireWorkbookParseSlot).mockReturnValue(release);
  vi.mocked(readDceWorkbook).mockResolvedValue({ ...sheet, sheets: [...sheet.sheets], rows: [], columns: [] });
  vi.mocked(readAffaireDocumentSource).mockResolvedValue(file);
});

it("rejects cross-origin simple requests and invalid worksheets before reading the private file", async () => {
  expect((await GET(new Request(url + "0"), { params })).status).toBe(400);
  expect((await GET(new Request(url + "256", { headers }), { params })).status).toBe(400);
  expect(readAffaireDocumentSource).not.toHaveBeenCalled();
  expect(acquireWorkbookParseSlot).not.toHaveBeenCalled();
});

it("uses the authorized file reader and returns only cells with a private no-store response", async () => {
  const request = new Request(url + "1", { headers });
  const response = await GET(request, { params });
  expect(readAffaireDocumentSource).toHaveBeenCalledWith(projectId, documentId, true, request.signal);
  expect(readDceWorkbook).toHaveBeenCalledWith(file.content, 1, request.signal);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toMatchObject({ ok: true, data: sheet });
  expect(release).toHaveBeenCalledOnce();
});

it("reads the stored workbook only once for the requested sheet", async () => {
  const blob = new Blob([file.content]);
  const copy = vi.spyOn(blob, "arrayBuffer");
  vi.mocked(readAffaireDocumentSource).mockResolvedValueOnce({ ...file, content: blob });
  const request = new Request(url + "2", { headers });
  expect((await GET(request, { params })).status).toBe(200);
  expect(copy).toHaveBeenCalledOnce();
  expect(readDceWorkbook).toHaveBeenCalledWith(file.content, 2, request.signal);
  expect(release).toHaveBeenCalledOnce();
});

it("refuses oversized workbooks before copying or parsing and returns the worker slot", async () => {
  const blob = new Blob([file.content]);
  const copy = vi.spyOn(blob, "arrayBuffer");
  vi.mocked(readAffaireDocumentSource).mockResolvedValueOnce({ ...file, content: blob, byteLength: 16 * 1024 ** 2 + 1 });
  expect((await GET(new Request(url + "0", { headers }), { params })).status).toBe(400);
  expect(copy).not.toHaveBeenCalled();
  expect(readDceWorkbook).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("does not copy the Blob if the caller left while the file was being read", async () => {
  const blob = new Blob([file.content]);
  const copy = vi.spyOn(blob, "arrayBuffer");
  const controller = new AbortController();
  vi.mocked(readAffaireDocumentSource).mockImplementationOnce(async () => {
    controller.abort();
    return { ...file, content: blob };
  });
  const result = await GET(new Request(url + "0", { headers, signal: controller.signal }), { params });
  expect(result.status).toBe(400);
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(copy).not.toHaveBeenCalled();
  expect(readDceWorkbook).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("keeps a download of the original out of the workbook parser", async () => {
  const blob = new Blob([file.content]);
  vi.mocked(readAffaireDocumentSource).mockResolvedValueOnce({ ...file, content: blob });
  const request = new Request(url + "0&download=1");
  const response = await GET(request, { params });
  expect(readAffaireDocumentSource).toHaveBeenCalledWith(projectId, documentId, true, request.signal);
  expect(readDceWorkbook).not.toHaveBeenCalled();
  expect(acquireWorkbookParseSlot).not.toHaveBeenCalled();
  expect(response.headers.get("content-disposition")).toContain("attachment");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(file.content);
});
