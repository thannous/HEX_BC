import { MAX_FILE_SIZE_BYTES } from "@/lib/file-validation";
import { readAllRows } from "@/lib/supabase/read-all";
import { ZipArchive } from "archiver";
import { NextResponse } from "next/server";
import { promisify } from "node:util";
import { deflateRaw } from "node:zlib";
import { once } from "node:events";
import { Readable } from "node:stream";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { BUSINESS_DOCUMENT_THEME } from "@/lib/documents/document-theme";
import { jsonApiError } from "@/lib/http/api-response";
import { formatOrderQuantity } from "@/lib/purchase-orders/quantities";
import { assertCompletePurchaseOrderSnapshot, getAccessiblePurchaseOrderOrNull } from "@/lib/purchase-orders/access";
import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";
import { PURCHASE_ORDER_DELIVERY_MODE_LABELS } from "@/lib/purchase-orders/line-kinds";
import { DEVIS_BUCKET } from "@/lib/storage/buckets";

export const runtime = "nodejs";

type OrderRow = {
  id: string;
  reference: string;
  order_number: number;
  edit_revision: number;
  status: OrderStatus;
  order_date: string;
  expected_delivery_date: string | null;
  notes: string | null;
  total_ht_cents: number;
  total_tax_cents: number;
  total_ttc_cents: number;
  currency: string;
  suppliers: { name: string } | null;
  delivery_sites: { name: string } | null;
  // TI-691: an order made from a material request may have no site; it says how it is delivered, and its affaire.
  manual_delivery: import("@/lib/purchase-orders/delivery").ManualDelivery | null;
  delivery_mode: "site" | "office" | "counter" | null;
  project: { name: string } | null;
  purchase_order_items: OrderItemRow[];
};

type OrderItemRow = {
  designation: string;
  reference: string | null;
  quantity: number;
  position: number;
  unit: string | null;
  price_unit: string | null;
  line_tax_cents: number;
  line_total_ttc_cents: number;
  unit_price_ht_cents: number;
  line_total_ht_cents: number;
  // TI-691: a price for 10, 100 or 1 000 units; a discount's totals are negative.
  price_per: number;
};

type DevisRow = {
  id: string;
  name: string;
  original_filename: string;
  storage_path: string;
  file_size_bytes: number;
  mime_type: string;
  position: number;
};

function formatDate(dateStr: string | null) {
  if (!dateStr) return "";
  if (dateStr === "TBD") return "À déterminer";
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().split("T")[0];
}

const euro = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

function formatEUR(valueCents: number) {
  return euro.format(valueCents / 100);
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeFilename(value: string) {
  const normalized = value
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/_{2,}/g, "_")
    .replace(/-+/g, "-")
    .replace(/^[_-]+|[_-]+$/g, "");
  return normalized.length > 0 ? normalized : "bon_de_commande";
}

const documentColors = BUSINESS_DOCUMENT_THEME.colors;

function buildOrderHtml(order: OrderRow, items: OrderItemRow[]) {
  const supplierName = order.suppliers?.name ?? "Fournisseur";
  const delivery = order.manual_delivery;
  const siteName = delivery ? [delivery.address, delivery.contactName, delivery.contactPhone].filter(Boolean).join(" · ") : order.delivery_sites?.name
    ?? (order.delivery_mode ? PURCHASE_ORDER_DELIVERY_MODE_LABELS[order.delivery_mode] : null)
    ?? "Chantier";
  const affaireName = order.project?.name?.trim() ?? "";
  const reference = order.reference || String(order.order_number);
  const orderDate = formatDate(order.order_date);
  const expectedDelivery = formatDate(order.expected_delivery_date);
  const notes = order.notes?.trim() ?? "";

  const rows = items
    .map((item) => {
      const designation = escapeHtml(item.designation || "-");
      const referenceItem = escapeHtml(item.reference ?? "");
      return `
        <tr>
          <td>${designation}</td>
          <td>${referenceItem}</td>
          <td class="num">${formatOrderQuantity(item.quantity)}</td>
          <td>${escapeHtml(item.unit?.trim() || "Unité à confirmer")}</td>
          <td class="num">${formatEUR(item.unit_price_ht_cents)} / ${item.price_per > 1 ? `${item.price_per} ` : ""}${escapeHtml(item.price_unit?.trim() || "unité à confirmer")}</td>
          <td class="num">${formatEUR(item.line_total_ht_cents)}</td>
          <td class="num">${formatEUR(item.line_tax_cents)}</td>
          <td class="num">${formatEUR(item.line_total_ttc_cents)}</td>
        </tr>
      `;
    })
    .join("");

  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Bon de commande ${escapeHtml(reference)}</title>
    <style>
      :root {
        color-scheme: light;
        font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
        color: #0f172a;
        background: ${documentColors.white};
      }
      body {
        margin: 0;
        padding: 32px 40px;
      }
      h1 {
        font-size: 22px;
        margin: 0 0 8px;
      }
      .meta {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 16px;
        margin: 24px 0;
      }
      .card {
        border: 1px solid ${documentColors.surfaceStrong};
        border-radius: 12px;
        padding: 14px 16px;
        background: ${documentColors.surface};
      }
      .label {
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: ${documentColors.muted};
        margin-bottom: 4px;
      }
      .value {
        font-weight: 600;
        color: #1e293b;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        margin-top: 18px;
      }
      th, td {
        padding: 10px 12px;
        border-bottom: 1px solid ${documentColors.surfaceStrong};
        font-size: 13px;
      }
      th {
        text-align: left;
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: ${documentColors.muted};
        background: #f1f5f9;
      }
      .num {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .totals {
        margin-top: 18px;
        display: flex;
        justify-content: flex-end;
      }
      .totals .card {
        min-width: 240px;
      }
      .notes {
        margin-top: 18px;
        padding: 12px 14px;
        border-left: 4px solid #1e3a5f;
        background: ${documentColors.surface};
        white-space: pre-wrap;
      }
    </style>
  </head>
  <body>
    <h1>Bon de commande ${escapeHtml(reference)}</h1>
    <div class="meta">
      <div class="card">
        <div class="label">Fournisseur</div>
        <div class="value">${escapeHtml(supplierName)}</div>
      </div>
      <div class="card">
        <div class="label">${order.delivery_sites ? "Chantier" : "Livraison"}</div>
        <div class="value">${escapeHtml(siteName)}</div>
      </div>
      ${affaireName ? `<div class="card">
        <div class="label">Affaire</div>
        <div class="value">${escapeHtml(affaireName)}</div>
      </div>` : ""}
      <div class="card">
        <div class="label">Date commande</div>
        <div class="value">${escapeHtml(orderDate)}</div>
      </div>
      <div class="card">
        <div class="label">Livraison prévue</div>
        <div class="value">${escapeHtml(expectedDelivery || "-")}</div>
      </div>
      <div class="card">
        <div class="label">Statut</div>
        <div class="value">${escapeHtml(order.status)}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th>Designation</th>
          <th>Référence</th>
          <th class="num">Quantité</th>
          <th>Unité</th>
          <th class="num">P.U. HT</th>
          <th class="num">Total HT</th>
          <th class="num">TVA</th>
          <th class="num">Total TTC</th>
        </tr>
      </thead>
      <tbody>
        ${rows || `<tr><td colspan="8">Aucun article</td></tr>`}
      </tbody>
    </table>

    <div class="totals">
      <div class="card">
        <div class="label">Total HT</div>
        <div class="value">${formatEUR(order.total_ht_cents)}</div>
        <div class="label" style="margin-top:10px;">Total TVA</div>
        <div class="value">${formatEUR(order.total_tax_cents)}</div>
        <div class="label" style="margin-top:10px;">Total TTC</div>
        <div class="value">${formatEUR(order.total_ttc_cents)}</div>
      </div>
    </div>

    ${
      notes
        ? `<div class="notes"><div class="label">Notes</div>${escapeHtml(notes)}</div>`
        : ""
    }
  </body>
</html>`;
}

const compressSample = promisify(deflateRaw);

// ZIP chooses a compression method before reading the entry. Only bypass
// DEFLATE on large binary documents with negligible savings across a
// 64 KiB sample. Text, workbooks and small attachments keep their compression.
async function alreadyCompressed(blob: Blob, type: string) {
  if (blob.size < 1024 * 1024 || !/^(?:application\/pdf|image\/(?:jpeg|png|webp))$/i.test(type)) return false;
  const length = 8192;
  const slices = 8;
  const sample = new Blob(Array.from({ length: slices }, (_, index) => {
    const start = Math.floor((blob.size - length) * index / (slices - 1));
    return blob.slice(start, start + length);
  }));
  const probe = await compressSample(new Uint8Array(await sample.arrayBuffer()), { level: 1 });
  return probe.byteLength >= sample.size * 0.995;
}

async function blobToReadable(blob: Blob) {
  if ("stream" in blob) {
    const stream = blob.stream();
    if ("fromWeb" in Readable) {
      return Readable.fromWeb(stream as never);
    }
  }
  const buffer = Buffer.from(await blob.arrayBuffer());
  return Readable.from(buffer);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let context;
  try {
    context = await getAuthenticatedTenantContext();
  } catch (error) {
    return jsonApiError(error);
  }

  const { supabase } = context;

  const order = await getAccessiblePurchaseOrderOrNull<OrderRow>(
    supabase,
    id,
    "id, reference, order_number, edit_revision, status, order_date, expected_delivery_date, notes, total_ht_cents, total_tax_cents, total_ttc_cents, currency, suppliers!purchase_orders_supplier_id_fkey ( name ), delivery_sites!purchase_orders_delivery_site_id_fkey ( name ), manual_delivery, delivery_mode, project:estimate_projects!purchase_orders_project_id_fkey ( name ), purchase_order_items!purchase_order_items_purchase_order_id_fkey ( designation, reference, position, quantity, unit, price_unit, price_per, unit_price_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents )"
  );

  if (!order) {
    return NextResponse.json(
      { error: "Bon de commande introuvable." },
      { status: 404 }
    );
  }

  try {
    await assertCompletePurchaseOrderSnapshot(supabase, id, order.edit_revision, order.purchase_order_items?.length ?? -1);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Lecture modifiée. Rechargez la commande." }, { status: 409 });
  }

  const devisResult = await readAllRows(() => supabase
    .from("purchase_order_devis")
    .select("id, name, original_filename, storage_path, file_size_bytes, mime_type, position", { count: "exact" })
    .eq("purchase_order_id", id)
    .order("position", { ascending: true }));
  if (devisResult.error || !Array.isArray(order.purchase_order_items)) {
    return NextResponse.json({ error: "Impossible de lire les éléments du dossier de commande." }, { status: 500 });
  }
  const items = [...order.purchase_order_items].sort((left, right) => left.position - right.position);
  const devis = (devisResult.data ?? []) as DevisRow[];
  const orderHtml = buildOrderHtml(order, items);

  // Start the response before the last download. Archiver queues appended
  // streams, so wait for an entry to drain before retaining the next Blob.
  const large = devis.some(item => item.file_size_bytes >= 256 * 1024);
  const archive = new ZipArchive({
    zlib: large ? { level: 9, memLevel: 9, chunkSize: 64 * 1024 } : { level: 9 },
  });
  const reader = new AbortController();
  const { signal } = reader;
  let source: Readable | undefined;
  const cancel = () => {
    reader.abort();
    source?.destroy();
    archive.abort();
  };
  const disconnect = () => {
    reader.abort();
    archive.destroy(new Error("Téléchargement interrompu."));
  };
  archive.once("close", () => {
    request.signal.removeEventListener("abort", disconnect);
    cancel();
  });
  const zipStream = Readable.toWeb(archive, {
    strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength },
  }) as unknown as ReadableStream<Uint8Array>;
  request.signal.addEventListener("abort", disconnect, { once: true });

  async function waitForEntry() {
    await once(archive, "entry", { signal });
    source = undefined;
    // Both the HTML and stored files are Buffers or strings. Archiver may
    // finish an entry before the client has made room for another one.
    while (archive.isPaused()) await once(archive, "resume", { signal });
  }

  async function write() {
    request.signal.throwIfAborted();
    archive.append(orderHtml, { name: "bon-de-commande.html" });
    await waitForEntry();

    const download = async (item: DevisRow) => {
      if (signal.aborted) return null;
      try {
        const { data } = await supabase.storage.from(DEVIS_BUCKET).download(item.storage_path, {}, { signal });
        return data;
      } catch {
        return null;
      }
    };
    let queued: ReturnType<typeof download> | undefined;
    const usedNames = new Set<string>();
    for (const [index, item] of devis.entries()) {
      if (signal.aborted) return;
      const data = await (queued ?? download(item));
      queued = undefined;
      if (!data || signal.aborted) continue;
      let entry: Buffer | Readable;
      try {
        const store = data.size <= MAX_FILE_SIZE_BYTES && await alreadyCompressed(data, item.mime_type).catch(() => false);
        if (signal.aborted) return;
        // A stored entry must carry its size and CRC in the local header for
        // sequential readers such as ZipInputStream. Archiver needs a Buffer
        // for this. A stream uses a trailing descriptor, valid for DEFLATE.
        entry = store ? Buffer.from(await data.arrayBuffer()) : await blobToReadable(data);
      } catch {
        // Keep the existing partial-archive contract for unavailable objects.
        continue;
      }
      source = Buffer.isBuffer(entry) ? undefined : entry;
      if (signal.aborted) {
        source?.destroy();
        return;
      }
      const base = sanitizeFilename(item.original_filename || item.name || `document-${index + 1}`);
      let name = base;
      let counter = 1;
      while (usedNames.has(name)) name = `${base}-${counter++}`;
      usedNames.add(name);

      source?.once("error", error => archive.destroy(error));
      archive.append(entry, { store: Buffer.isBuffer(entry), name: `documents/${name}` });
      const next = devis[index + 1];
      if (source && next && data.size + next.file_size_bytes <= MAX_FILE_SIZE_BYTES) queued = download(next);
      await waitForEntry();
    }
    await archive.finalize();
  }
  void write().catch(error => {
    if (!signal.aborted) archive.destroy(error);
  });

  const zipFilename = sanitizeFilename(
    `bon_de_commande_${order.reference || order.order_number}`
  );

  const headers = new Headers({
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${zipFilename}.zip"`,
  });

  return new Response(zipStream, { headers });
}
