import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/assembly-dimension-variants-server", () => ({
  getDimensionVariantProposal: vi.fn(),
  createDimensionVariants: vi.fn(),
}));

import { GET, POST } from "@/app/api/estimates/assemblies/[assemblyId]/dimension-variants/route";
import {
  createDimensionVariants,
  getDimensionVariantProposal,
} from "@/lib/estimates/assembly-dimension-variants-server";

const MODEL = "00000000-0000-4000-8000-000000000001";
const LINE = "00000000-0000-4000-8000-0000000000a1";
const params = (assemblyId = MODEL) => ({ params: Promise.resolve({ assemblyId }) });
const url = `http://localhost/api/estimates/assemblies/${MODEL}/dimension-variants`;
const post = (body: unknown) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => vi.clearAllMocks());

describe("/api/estimates/assemblies/{assemblyId}/dimension-variants", () => {
  it("returns the proposal of the model kit", async () => {
    vi.mocked(getDimensionVariantProposal).mockResolvedValue({ dimensions: [] } as never);
    const response = await GET(new Request(url), params());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { dimensions: [] } });
    expect(getDimensionVariantProposal).toHaveBeenCalledWith(MODEL);
  });

  it("refuses an identifier that is not a UUID", async () => {
    const response = await GET(new Request(url), params("not-a-uuid"));
    expect(response.status).toBe(400);
    expect(getDimensionVariantProposal).not.toHaveBeenCalled();
  });

  it("creates the kits kept and returns those created and those not", async () => {
    const outcome = { created: [{ id: "kit-25", name: "Réseau fictif DN25", dimension: "DN25", rounded_hours: [] }], not_created: [] };
    vi.mocked(createDimensionVariants).mockResolvedValue(outcome);
    const body = { kits: [{ dimension: "DN25", name: " Réseau fictif DN25 ", lines: [{ model_item_id: LINE, product_id: null, quantity: 2 }] }] };

    const response = await POST(post(body), params());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: outcome });
    expect(createDimensionVariants).toHaveBeenCalledWith(MODEL, {
      kits: [{ dimension: "DN25", name: "Réseau fictif DN25", lines: [{ model_item_id: LINE, product_id: null, quantity: 2 }] }],
    });
  });

  it("refuses an empty selection or an unknown field before any write", async () => {
    expect((await POST(post({ kits: [] }), params())).status).toBe(400);
    expect((await POST(post({ kits: [{ dimension: "DN25", name: "Kit", lines: [], unit_price_cents: 1 }] }), params())).status).toBe(400);
    expect(createDimensionVariants).not.toHaveBeenCalled();
  });
});
