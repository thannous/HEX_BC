import { createHash } from "node:crypto";
import { crc32, inflateRawSync } from "node:zlib";
import { ZipArchive } from "archiver";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The HTTP pagination contract is exercised with the real SDK in read-all.test.ts.
// These retained domain tests supply complete query results at the reader boundary.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: vi.fn(),
}));

vi.mock("@/lib/purchase-orders/access", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/purchase-orders/access")>(),
  getAccessiblePurchaseOrderOrNull: vi.fn(),
}));

import { GET } from "@/app/api/purchase-orders/[id]/zip/route";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { getAccessiblePurchaseOrderOrNull } from "@/lib/purchase-orders/access";

const ORDER_ID = "55555555-5555-4555-8555-555555555555";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "66666666-6666-4666-8666-666666666666";

/**
 * Lecteur ZIP minimal (sans dependance) : lit le repertoire central puis
 * décompresse chaque entrée. Pour une entrée sans compression, il vérifie
 * aussi le CRC et les tailles dans l’en-tête local pour la lecture séquentielle.
 */
function readZipEntries(buffer: Buffer) {
  const eocdSignature = 0x06054b50;
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer.readUInt32LE(offset) === eocdSignature) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Archive invalide : fin de repertoire central introuvable.");
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let cursor = buffer.readUInt32LE(eocdOffset + 16);
  const entries: { name: string; content: Buffer; compressionMethod: number }[] = [];

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Archive invalide : entree de repertoire central cassee.");
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Archive invalide : en-tete local absent pour ${name}.`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      // Stored data needs its length up front for streaming ZIP readers.
      expect(buffer.readUInt16LE(localOffset + 6) & 8).toBe(0);
      expect(buffer.readUInt32LE(localOffset + 14)).toBe(crc32(raw));
      expect(buffer.readUInt32LE(localOffset + 18)).toBe(raw.length);
      expect(buffer.readUInt32LE(localOffset + 22)).toBe(raw.length);
    }
    entries.push({
      name, compressionMethod,
      content: compressionMethod === 0 ? Buffer.from(raw) : inflateRawSync(raw),
    });

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function buildOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    reference: "BC-2026-001",
    order_number: 42,
    status: "sent",
    order_date: "2026-07-01",
    expected_delivery_date: "2026-07-15",
    notes: "Livraison en matinee",
    total_ht_cents: 100_000,
    total_tax_cents: 20_000,
    total_ttc_cents: 120_000,
    currency: "EUR",
    edit_revision: 1,
    purchase_order_items: [],
    suppliers: { name: "Fournisseur Test" },
    delivery_sites: { name: "Chantier Nord" },
    ...overrides,
  };
}

type DevisFixture = {
  id: string;
  name: string;
  original_filename: string;
  storage_path: string;
  file_size_bytes: number;
  mime_type: string;
  position: number;
};

function testDocument(n: number, size = 100): DevisFixture {
  const name = "piece-" + n + ".pdf";
  return {
    id: String(n), name, original_filename: name, storage_path: "tenant/" + name,
    file_size_bytes: size, mime_type: "application/pdf", position: n,
  };
}

function createSupabaseMock(options: {
  items?: Record<string, unknown>[];
  devis?: DevisFixture[];
  downloads?: Record<string, Blob | null | (() => never)>;
} = {}) {
  const {
    items = [],
    devis = [],
    downloads = {},
  } = options;

  type Download = (path: string, options?: unknown, init?: { signal: AbortSignal }) => Promise<{ data: Blob | null; error: null }>;
  const download = vi.fn<Download>(async (storagePath) => {
    const entry = downloads[storagePath];
    if (typeof entry === "function") return entry();
    return { data: entry ?? null, error: null };
  });

  const selectFor = (rows: Record<string, unknown>[]) => ({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        order: vi.fn().mockResolvedValue({ data: rows, error: null }),
      })),
    })),
  });

  return {
    download,
    supabase: {
      from: vi.fn((table: string) => {
        if (table === "purchase_order_items") return {
          select: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ count: items.length, error: null }) })),
        };
        if (table === "purchase_orders") return {
          select: vi.fn(() => ({ eq: vi.fn(() => ({ single: vi.fn().mockResolvedValue({ data: { edit_revision: 1 }, error: null }) })) })),
        };
        if (table === "purchase_order_devis") return selectFor(devis);
        throw new Error(`Unexpected table: ${table}`);
      }),
      storage: {
        from: vi.fn((bucket: string) => {
          if (bucket !== "devis") {
            throw new Error(`Unexpected bucket: ${bucket}`);
          }
          return { download };
        }),
      },
    },
  };
}

function mockTenantContext(supabase: unknown) {
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({
    supabase,
    userId: USER_ID,
    tenantId: TENANT_ID,
    tenantRole: "engineer",
    isTenantAdmin: false,
    membership: {
      id: "membership-1",
      tenant_id: TENANT_ID,
      user_id: USER_ID,
      role: "engineer",
      is_default: true,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  } as AuthenticatedTenantContext);
}

function callRoute(signal?: AbortSignal) {
  return GET(new Request("http://localhost", { signal }), {
    params: Promise.resolve({ id: ORDER_ID }),
  });
}

async function readZipResponse(response: Response) {
  return readZipEntries(Buffer.from(await response.arrayBuffer()));
}

// Hold the response unread through one entry and let the producer run its
// queued continuations. Count downloads before releasing backpressure.
async function readAfterPause(name: string, downloads: () => number, expected: number) {
  const stalled = Promise.withResolvers<number>();
  const append = ZipArchive.prototype.append;
  const spy = vi.spyOn(ZipArchive.prototype, "append").mockImplementation(function (this: ZipArchive, input, entry) {
    if (entry?.name === name) this.once("entry", () => setImmediate(() => stalled.resolve(downloads())));
    return append.call(this, input, entry);
  });
  try {
    const response = await callRoute();
    const pending = await stalled.promise;
    const entries = await readZipResponse(response);
    expect(pending).toBe(expected);
    return entries;
  } finally {
    spy.mockRestore();
  }
}

const mockedGetOrder = vi.mocked(getAccessiblePurchaseOrderOrNull);

describe("purchase order zip route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes complete local headers for dense PDFs, still deflates compressible ones, and preserves every byte", async () => {
    const size = 1024 * 1024;
    let seed = 1391;
    const dense = Uint8Array.from({ length: size }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    });
    const text = new Uint8Array(size).fill(65);
    const devis = [testDocument(1, size), testDocument(2, size)];
    const { supabase, download } = createSupabaseMock({ devis, downloads: {
      [devis[0].storage_path]: new Blob([dense]), [devis[1].storage_path]: new Blob([text]),
    } });
    mockTenantContext(supabase);
    mockedGetOrder.mockResolvedValue(buildOrder());
    const [, stored, deflated] = await readAfterPause("documents/" + devis[0].original_filename, () => download.mock.calls.length, 1);
    expect(stored.compressionMethod).toBe(0);
    expect(stored.content.equals(dense)).toBe(true);
    expect(deflated.compressionMethod).toBe(8);
    expect(deflated.content.equals(text)).toBe(true);
  });

  it("waits for the client before fetching attachments when the order alone fills the stream", async () => {
    const items = Array.from({ length: 900 }, (_, position) => ({
      designation: createHash("sha512").update(String(position)).digest("hex"), position,
      reference: "VIS-" + position, quantity: 1, unit: "u", price_unit: "u", price_per: 1,
      unit_price_ht_cents: 500, line_total_ht_cents: 500, line_tax_cents: 100, line_total_ttc_cents: 600,
    }));
    const doc = testDocument(1);
    const { supabase, download } = createSupabaseMock({ items, devis: [doc], downloads: { [doc.storage_path]: new Blob(["devis"]) } });
    mockTenantContext(supabase);
    mockedGetOrder.mockResolvedValue(buildOrder({ purchase_order_items: items }));
    const [, attachment] = await readAfterPause("bon-de-commande.html", () => download.mock.calls.length, 0);
    expect(attachment.content.toString()).toBe("devis");
  });

  it.each(["body", "request"])("releases the active download when the %s is cancelled", async source => {
    const controller = new AbortController();
    const reads = createSupabaseMock({ devis: [testDocument(1), testDocument(2)] });
    const begun = Promise.withResolvers<void>();
    const stop = Promise.withResolvers<void>();
    const aborted = vi.fn(() => stop.resolve());
    reads.download.mockImplementationOnce(async (_path, _options, init) => {
      init?.signal?.addEventListener("abort", aborted, { once: true });
      begun.resolve();
      await stop.promise;
      return { data: null, error: null };
    });
    mockTenantContext(reads.supabase);
    mockedGetOrder.mockResolvedValue(buildOrder());
    const opening = callRoute(controller.signal);
    try {
      // The response must be available even when the first object is not.
      expect(await Promise.race([opening.then(() => "response"), begun.promise.then(() => "download")])).toBe("response");
      const response = await opening;
      await begun.promise;
      if (source === "request") {
        const consuming = response.arrayBuffer();
        controller.abort();
        await expect(consuming).rejects.toThrow();
      } else {
        await response.body!.cancel();
      }
      await stop.promise;
      expect(aborted).toHaveBeenCalledTimes(1);
      expect(reads.download).toHaveBeenCalledTimes(1);
    } finally {
      stop.resolve();
    }
  });

  it("appends downloaded devis under documents/ and de-duplicates names", async () => {
    const devis: DevisFixture[] = [
      {
        id: "devis-1",
        name: "Devis A",
        original_filename: "devis.pdf",
        storage_path: "tenant/devis-1.pdf",
        file_size_bytes: 12,
        mime_type: "application/pdf",
        position: 1,
      },
      {
        id: "devis-2",
        name: "Devis B",
        original_filename: "devis.pdf",
        storage_path: "tenant/devis-2.pdf",
        file_size_bytes: 12,
        mime_type: "application/pdf",
        position: 2,
      },
    ];

    const { supabase, download } = createSupabaseMock({
      devis,
      downloads: {
        "tenant/devis-1.pdf": new Blob(["contenu-devis-1"]),
        "tenant/devis-2.pdf": new Blob(["contenu-devis-2"]),
      },
    });
    mockTenantContext(supabase);
    mockedGetOrder.mockResolvedValue(buildOrder());

    const response = await callRoute();
    const entries = await readZipResponse(response);

    expect(download).toHaveBeenCalledTimes(2);
    expect(entries.map((entry) => entry.name)).toEqual([
      "bon-de-commande.html",
      "documents/devis.pdf",
      "documents/devis.pdf-1",
    ]);

    const byName = new Map(entries.map((entry) => [entry.name, entry.content]));
    expect(byName.get("documents/devis.pdf")?.toString("utf8")).toBe(
      "contenu-devis-1"
    );
    expect(byName.get("documents/devis.pdf-1")?.toString("utf8")).toBe(
      "contenu-devis-2"
    );
  });

  it("skips devis that fail to download without breaking the archive", async () => {
    const devis: DevisFixture[] = [
      {
        id: "devis-ko",
        name: "Devis KO",
        original_filename: "casse.pdf",
        storage_path: "tenant/casse.pdf",
        file_size_bytes: 0,
        mime_type: "application/pdf",
        position: 1,
      },
      {
        id: "devis-ok",
        name: "Devis OK",
        original_filename: "ok.pdf",
        storage_path: "tenant/ok.pdf",
        file_size_bytes: 9,
        mime_type: "application/pdf",
        position: 2,
      },
    ];

    const { supabase } = createSupabaseMock({
      devis,
      downloads: {
        "tenant/casse.pdf": () => {
          throw new Error("storage down");
        },
        "tenant/ok.pdf": new Blob(["contenu-ok"]),
      },
    });
    mockTenantContext(supabase);
    mockedGetOrder.mockResolvedValue(buildOrder());

    const response = await callRoute();
    const entries = await readZipResponse(response);

    expect(response.status).toBe(200);
    expect(entries.map((entry) => entry.name)).toEqual([
      "bon-de-commande.html",
      "documents/ok.pdf",
    ]);
  });
});
