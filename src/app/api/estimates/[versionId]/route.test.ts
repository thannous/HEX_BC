import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/version-read-server", () => ({ getEstimateVersionDetails: vi.fn() }));
vi.mock("@/lib/estimates/version-settings-server", () => ({ patchEstimateVersion: vi.fn() }));

import { EDITOR_COLUMNS_MEDIA_TYPE, editorItemColumnsSchema } from "@/lib/estimates/editor-item-columns";
import { GET } from "@/app/api/estimates/[versionId]/route";
import { ESTIMATE_VERSION_CONFLICT_MESSAGE } from "@/lib/estimates/constants";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { conflict } from "@/lib/http/api-response";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const read = () => GET(new Request(`http://localhost/api/estimates/${VERSION_ID}`), { params: Promise.resolve({ versionId: VERSION_ID }) });
const negotiated = (accept: string) => GET(new Request(`http://localhost/api/estimates/${VERSION_ID}`, {
  headers: { Accept: accept },
}), { params: Promise.resolve({ versionId: VERSION_ID }) });
const crossed = () => conflict(ESTIMATE_VERSION_CONFLICT_MESSAGE, undefined, "VERSION_CONFLICT");

describe("the editor's read of a version", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps the normal response by default and projects only the final authorized editor snapshot on request", async () => {
    const items = Array.from({ length: 128 }, (_, i) => ({ id: `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`, title: "Identique", cents: i }));
    const data = { version: { id: VERSION_ID, content_revision: 8 }, items, allowed_tax_rates_bp: [2000] };
    vi.mocked(getEstimateVersionDetails).mockResolvedValue(data as never);
    for (const accept of ["application/json", "*/*", EDITOR_COLUMNS_MEDIA_TYPE + ";q=0"]) {
      const response = await negotiated(accept);
      expect(response.headers.get("Vary")).toBe("Accept");
      expect(response.headers.get("Content-Type")).toContain("application/json");
      expect(await response.json()).toEqual({ ok: true, data });
    }
    vi.mocked(getEstimateVersionDetails).mockRejectedValueOnce(crossed());
    const response = await negotiated(EDITOR_COLUMNS_MEDIA_TYPE + ", application/json");
    expect(response.headers.get("Content-Type")).toBe(EDITOR_COLUMNS_MEDIA_TYPE);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Accept");
    const result = await response.json();
    expect(editorItemColumnsSchema.safeParse(result.data.items).success).toBe(true);
    expect(result.data).toEqual({ ...data, items: {
      layout: "columns-v1", count: 128,
      fields: { id: items.map((item) => item.id), title: "Identique", cents: items.map((item) => item.cents) },
    } });
    expect(getEstimateVersionDetails).toHaveBeenCalledTimes(5);
    vi.mocked(getEstimateVersionDetails).mockResolvedValueOnce({ ...data, items: [] } as never);
    const small = await negotiated(EDITOR_COLUMNS_MEDIA_TYPE + ", application/json");
    expect(small.headers.get("Content-Type")).toContain("application/json");
    expect((await small.json()).data.items).toEqual([]);
  });

  // Undoing a deletion writes the line, then its siblings' order. A page reloaded between the two read the version,
  // then its items, and found the version changed: the editor opened on « Impossible d’ouvrir le chiffrage ».
  it("opens on the snapshot read after a write crossed the first read", async () => {
    const snapshot = { version: { id: VERSION_ID, content_revision: 8 }, items: [] };
    vi.mocked(getEstimateVersionDetails).mockRejectedValueOnce(crossed()).mockResolvedValueOnce(snapshot as never);
    const response = await read();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: snapshot });
    expect(getEstimateVersionDetails).toHaveBeenCalledTimes(2);
    expect(getEstimateVersionDetails).toHaveBeenLastCalledWith(VERSION_ID, { includeEditorTaxRates: true });
  });

  it("still answers the conflict of a version that changes under every read", async () => {
    vi.mocked(getEstimateVersionDetails).mockRejectedValue(crossed());
    const response = await read();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT" } });
    expect(getEstimateVersionDetails).toHaveBeenCalledTimes(3);
  });
});
