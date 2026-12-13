import { beforeEach, expect, it, vi } from "vitest";
import { readAffaireDocumentPreview } from "@/lib/affaires/intake-document-preview";
import { readDceWorkbook } from "@/lib/affaires/dce-workbook";
import { acquireWorkbookParseSlot } from "@/lib/spreadsheet-workbook-parse-pool";
import { GET } from "./route";

vi.mock("@/lib/affaires/intake-document-preview", () => ({ readAffaireDocumentPreview: vi.fn() }));
vi.mock("@/lib/affaires/dce-workbook", () => ({ readDceWorkbook: vi.fn() }));
vi.mock("@/lib/spreadsheet-workbook-parse-pool", () => ({ acquireWorkbookParseSlot: vi.fn() }));
const projectId = "11111111-1111-4111-8111-111111111111";
const documentId = "22222222-2222-4222-8222-222222222222";
const params = Promise.resolve({ projectId, documentId });
const url = "https://app.test/preview?preview=office&sheet=";
const headers = { "X-MergeOne-DCE": "1" };
const release = vi.fn();
const file = { bytes: new Uint8Array([5, 6]), fileName: "Bordereau.xlsx", mimeType: "application/octet-stream" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(acquireWorkbookParseSlot).mockReturnValue(release);
  vi.mocked(readAffaireDocumentPreview).mockResolvedValue(file);
});

it("rejects cross-origin simple requests and invalid worksheets before reading the private file", async () => {
  expect((await GET(new Request(url + "0"), { params })).status).toBe(400);
  expect((await GET(new Request(url + "256", { headers }), { params })).status).toBe(400);
  expect(readAffaireDocumentPreview).not.toHaveBeenCalled();
  expect(acquireWorkbookParseSlot).not.toHaveBeenCalled();
});

it("uses the authorized file reader and returns only cells with a private no-store response", async () => {
  const sheet = { kind: "excel", sheets: ["DPGF", "Postes"], truncated: false, rows: [], columns: [] } as const;
  vi.mocked(readDceWorkbook).mockResolvedValue({ ...sheet, sheets: [...sheet.sheets], rows: [], columns: [] });
  const request = new Request(url + "1", { headers });
  const response = await GET(request, { params });
  expect(readAffaireDocumentPreview).toHaveBeenCalledWith(projectId, documentId, true, request.signal);
  expect(readDceWorkbook).toHaveBeenCalledWith(file.bytes, 1, request.signal);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toMatchObject({ ok: true, data: sheet });
  expect(release).toHaveBeenCalledOnce();
});

it("refuses oversized workbooks before parsing and returns the worker slot", async () => {
  vi.mocked(readAffaireDocumentPreview).mockResolvedValue({ ...file, bytes: new Uint8Array(16 * 1024 ** 2 + 1) });
  expect((await GET(new Request(url + "0", { headers }), { params })).status).toBe(400);
  expect(readDceWorkbook).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});
