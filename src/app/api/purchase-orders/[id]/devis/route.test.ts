import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: vi.fn(),
}));

vi.mock("@/lib/purchase-orders/access", () => ({
  canWritePurchaseOrders: vi.fn(),
  getAccessiblePurchaseOrderOrNull: vi.fn(),
}));

import { GET, POST } from "@/app/api/purchase-orders/[id]/devis/route";
import {
  DEVIS_ID,
  ORDER_ID,
  TENANT_ID,
  USER_ID,
  buildAuthenticatedTenantContext,
  buildDevisRecord,
  createDevisSupabaseMock,
} from "@/app/api/purchase-orders/[id]/devis/devis.test-utils";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import {
  canWritePurchaseOrders,
  getAccessiblePurchaseOrderOrNull,
} from "@/lib/purchase-orders/access";

const params = { params: Promise.resolve({ id: ORDER_ID }) };
const mockedGetOrder = vi.mocked(getAccessiblePurchaseOrderOrNull);
const mockedCanWrite = vi.mocked(canWritePurchaseOrders);

function installHarness(
  options: Parameters<typeof createDevisSupabaseMock>[0] = {}
) {
  const harness = createDevisSupabaseMock(options);
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue(
    buildAuthenticatedTenantContext(harness.supabase)
  );
  return harness;
}

function uploadRequest(file: File, name?: string) {
  const formData = new FormData();
  formData.set("file", file);
  if (name !== undefined) formData.set("name", name);
  return new Request(`http://localhost/api/purchase-orders/${ORDER_ID}/devis`, {
    method: "POST",
    body: formData,
  });
}

describe("purchase order devis collection route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGetOrder.mockResolvedValue({
      id: ORDER_ID,
      tenant_id: TENANT_ID,
      status: "draft",
    } as never);
    mockedCanWrite.mockResolvedValue(true);
  });

  const files = (count: number) => Array.from({ length: count }, (_, n) =>
    buildDevisRecord({ position: n + 1, storage_path: `purchase-orders/${ORDER_ID}/devis-${n}.pdf` })
  );
  const read = () => GET(new Request(`http://localhost/api/purchase-orders/${ORDER_ID}/devis`), params);
  const batchLink = (path: string) => ({
    path, error: null, signedUrl: `https://storage.test/storage/v1/object/sign/devis/${path}?token=test`,
  });

  it("keeps the query order, even when Storage returns the links in reverse order", async () => {
    const listData = files(3);
    const paths = listData.map(file => file.storage_path);
    const storage = installHarness({ listData });
    storage.createSignedUrls.mockResolvedValue({ data: [...paths].reverse().map(batchLink), error: null });

    const response = await read();
    expect(response.status).toBe(200);
    expect(storage.queries.list.eq).toHaveBeenCalledWith("purchase_order_id", ORDER_ID);
    expect(storage.createSignedUrls).toHaveBeenCalledExactlyOnceWith(paths, 600);
    expect(storage.createSignedUrl).not.toHaveBeenCalled();
    const { items } = await response.json();
    expect(items.map((item: { downloadUrl: string }) => item.downloadUrl)).toEqual(paths.map(p => batchLink(p).signedUrl));
  });

  it("bounds signing batches and keeps the single-path call for a lone document", async () => {
    const listData = files(49);
    const storage = installHarness({ listData });
    storage.createSignedUrls.mockImplementation(async (paths: string[]) => ({ data: paths.map(batchLink), error: null }));
    expect((await read()).status).toBe(200);
    expect(storage.createSignedUrls.mock.calls.map(([paths]) => paths.length)).toEqual([24, 24]);
    expect(storage.createSignedUrl).toHaveBeenCalledExactlyOnceWith(listData[48].storage_path, 600);
  });

  it.each(["unsupported", "missing", "unknown", "duplicate", "mismatch", "empty", "no token"])(
    "keeps the per-object results when a batch is %s",
    async (issue) => {
      const listData = files(2);
      const storage = installHarness({ listData });
      const [a, b] = listData.map(file => batchLink(file.storage_path));
      const data = {
        unsupported: null, missing: [a], unknown: [a, batchLink("other.pdf")], duplicate: [b, b],
        mismatch: [{ ...a, signedUrl: b.signedUrl }, b], empty: [a, { ...b, signedUrl: null }],
        "no token": [a, { ...b, signedUrl: b.signedUrl.split("?")[0] }],
      }[issue];
      storage.createSignedUrls.mockResolvedValue({ data, error: data ? null : { message: "unsupported" } });
      const response = await read();
      expect(response.status).toBe(200);
      expect(storage.createSignedUrls).toHaveBeenCalledTimes(1);
      expect(storage.createSignedUrl).toHaveBeenCalledTimes(2);
      const { items } = await response.json();
      expect(items.map((item: { downloadUrl: string }) => item.downloadUrl)).toEqual(
        listData.map(file => `https://storage.test/${encodeURIComponent(file.storage_path)}`)
      );
    }
  );

  it("uses the same object checks when the SDK rejects an invalid batch payload", async () => {
    const listData = files(2);
    const storage = installHarness({ listData });
    storage.createSignedUrls.mockRejectedValue(new TypeError("data.map is not a function"));
    expect((await read()).status).toBe(200);
    expect(storage.createSignedUrls).toHaveBeenCalledOnce();
    expect(storage.createSignedUrl).toHaveBeenCalledTimes(2);
  });

  it("keeps a denied document unavailable and returns the original error to the API", async () => {
    const listData = files(2);
    const storage = installHarness({ listData, signedUrlErrorPath: listData[1].storage_path });
    storage.createSignedUrls.mockResolvedValue({
      data: [batchLink(listData[0].storage_path), { path: null, signedUrl: null, error: "missing" }], error: null,
    });
    const response = await read();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "signature indisponible" });
  });

  it("does not batch legacy names or repeated paths", async () => {
    for (const listData of [[buildDevisRecord(), buildDevisRecord()], [buildDevisRecord(), buildDevisRecord({ storage_path: "ancienne offre.pdf" })]]) {
      const storage = installHarness({ listData });
      expect((await read()).status).toBe(200);
      expect(storage.createSignedUrls).not.toHaveBeenCalled();
      expect(storage.createSignedUrl).toHaveBeenCalledTimes(2);
    }
  });

  it("does not sign before checking the order, or for an empty list", async () => {
    const storage = installHarness({ listData: files(2) });
    mockedGetOrder.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
    expect(storage.storageFrom).not.toHaveBeenCalled();
    mockedGetOrder.mockResolvedValue({ id: ORDER_ID } as never);
    const empty = installHarness();
    expect(await (await read()).json()).toEqual({ items: [] });
    expect(empty.storageFrom).not.toHaveBeenCalled();
  });

  it("hides an order of another tenant (404) and checks the role against the order's tenant", async () => {
    installHarness();
    mockedGetOrder.mockResolvedValue({
      id: ORDER_ID,
      tenant_id: "99999999-9999-4999-8999-999999999999",
      status: "draft",
    } as never);

    const response = await POST(
      uploadRequest(new File(["x"], "offre.pdf", { type: "application/pdf" })),
      params
    );

    expect(response.status).toBe(404);
    expect(mockedCanWrite).not.toHaveBeenCalled();
  });

  it("normalizes upload metadata and appends the next position", async () => {
    const inserted = buildDevisRecord({
      name: "Offre finale",
      original_filename: "../offre été.eml",
      storage_path: `purchase-orders/${ORDER_ID}/inserted.eml`,
      mime_type: "message/rfc822",
      position: 5,
    });
    const harness = installHarness({ lastPosition: 4, insertedData: inserted });
    const file = new File(["payload"], "../offre été.eml", {
      type: "message/rfc822",
    });

    const response = await POST(uploadRequest(file, "  Offre finale  "), params);

    expect(response.status).toBe(201);
    expect(harness.queries.position.eq).toHaveBeenCalledWith(
      "purchase_order_id",
      ORDER_ID
    );
    expect(harness.queries.position.order).toHaveBeenCalledWith("position", {
      ascending: false,
    });
    expect(harness.queries.position.limit).toHaveBeenCalledWith(1);

    const [storagePath, uploadedFile, uploadOptions] = harness.upload.mock.calls[0];
    expect(storagePath).toMatch(
      new RegExp(`^purchase-orders/${ORDER_ID}/[0-9a-f-]+-offre-t-\\.eml$`)
    );
    expect(uploadedFile).toBeInstanceOf(File);
    expect(uploadOptions).toEqual({
      contentType: "application/octet-stream",
      upsert: false,
    });
    expect(harness.insert).toHaveBeenCalledWith({
      purchase_order_id: ORDER_ID,
      user_id: USER_ID,
      name: "Offre finale",
      original_filename: "../offre été.eml",
      storage_path: storagePath,
      file_size_bytes: 7,
      mime_type: "message/rfc822",
      position: 5,
    });
    expect(await response.json()).toMatchObject({
      item: {
        id: DEVIS_ID,
        name: "Offre finale",
        position: 5,
      },
    });
  });

  it("removes the uploaded object when the database insert fails", async () => {
    const harness = installHarness({
      insertedData: null,
      insertError: { message: "insert refused" },
    });
    const file = new File(["payload"], "offre.pdf", {
      type: "application/pdf",
    });

    const response = await POST(uploadRequest(file), params);

    const storagePath = harness.upload.mock.calls[0]?.[0];
    expect(response.status).toBe(400);
    expect(harness.remove).toHaveBeenCalledOnce();
    expect(harness.remove).toHaveBeenCalledWith([storagePath]);
    expect(harness.createSignedUrl).not.toHaveBeenCalled();
  });
});
