import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/version-read-server", () => ({ getEstimateVersionDetails: vi.fn() }));
vi.mock("@/lib/estimates/version-settings-server", () => ({ patchEstimateVersion: vi.fn() }));

import { GET } from "@/app/api/estimates/[versionId]/route";
import { ESTIMATE_VERSION_CONFLICT_MESSAGE } from "@/lib/estimates/constants";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { conflict, forbidden } from "@/lib/http/api-response";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const read = () => GET(new Request(`http://localhost/api/estimates/${VERSION_ID}`), { params: Promise.resolve({ versionId: VERSION_ID }) });
const crossed = () => conflict(ESTIMATE_VERSION_CONFLICT_MESSAGE, undefined, "VERSION_CONFLICT");

describe("the editor's read of a version", () => {
  beforeEach(() => vi.clearAllMocks());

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

  it("answers a refusal at once", async () => {
    vi.mocked(getEstimateVersionDetails).mockRejectedValue(forbidden("Accès refusé."));
    expect((await read()).status).toBe(403);
    expect(getEstimateVersionDetails).toHaveBeenCalledTimes(1);
  });
});
