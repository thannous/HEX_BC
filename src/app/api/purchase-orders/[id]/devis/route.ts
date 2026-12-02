import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import { randomUUID } from "crypto";
import { NextResponse } from "next/server";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { jsonApiError } from "@/lib/http/api-response";
import { validateFileForUpload } from "@/lib/file-validation";
import {
  canWritePurchaseOrders,
  getAccessiblePurchaseOrderOrNull,
} from "@/lib/purchase-orders/access";
import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";
import { toDevisResponseItem } from "@/lib/purchase-orders/devis-response";
import { DEVIS_BUCKET } from "@/lib/storage/buckets";

const SIGNED_URL_TTL_SECONDS = 60 * 10;

function normalizeDisplayName(value: FormDataEntryValue | null, fallback: string) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function sanitizeFilename(filename: string) {
  const normalized = filename
    .replace(/[\\/]+/g, "-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");

  return normalized.length > 0 ? normalized : "fichier";
}

function getUploadContentType(file: File) {
  const trimmedType = file.type?.trim();
  if (!trimmedType) return undefined;

  if (trimmedType.startsWith("message/")) {
    return "application/octet-stream";
  }

  return trimmedType;
}

export async function GET(
  _request: Request,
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

  const order = await getAccessiblePurchaseOrderOrNull<{ id: string }>(
    supabase,
    id,
    "id"
  );

  if (!order) {
    return NextResponse.json(
      { error: "Bon de commande introuvable." },
      { status: 404 }
    );
  }

  const { data: devisData, error: devisError } = await supabase
    .from("purchase_order_devis")
    .select(
      "id, created_at, name, original_filename, storage_path, file_size_bytes, mime_type, position"
    )
    .eq("purchase_order_id", id)
    .order("position", { ascending: true });

  if (devisError) {
    return NextResponse.json({ error: devisError.message }, { status: 400 });
  }

  const devis = devisData ?? [];

  if (devis.length === 0) {
    return NextResponse.json({ items: [] });
  }

  const signedResults = await Promise.all(
    devis.map((item) =>
      supabase.storage.from(DEVIS_BUCKET).createSignedUrl(
        item.storage_path,
        SIGNED_URL_TTL_SECONDS
      )
    )
  );

  const signedError = signedResults.find((result) => result.error)?.error;
  if (signedError) {
    return NextResponse.json({ error: signedError.message }, { status: 500 });
  }

  const items = await Promise.all(devis.map(async (item, index) => {
    const signedUrl = await browserStorageUrl(signedResults[index]?.data?.signedUrl ?? null);
    return toDevisResponseItem(item, signedUrl);
  }));

  return NextResponse.json({ items });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let context;
  let formData;
  try {
    [context, formData] = await Promise.all([
      getAuthenticatedTenantContext(),
      request.formData().catch(() => null),
    ]);
  } catch (error) {
    return jsonApiError(error);
  }

  const { supabase, userId, tenantId } = context;

  if (!formData) {
    return NextResponse.json({ error: "Invalid form payload" }, { status: 400 });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "Aucun fichier fourni." },
      { status: 400 }
    );
  }

  const validation = validateFileForUpload(file);
  if (!validation.valid) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const order = await getAccessiblePurchaseOrderOrNull<{
    id: string;
    tenant_id: string;
    status: OrderStatus;
  }>(supabase, id, "id, tenant_id, status");

  if (!order) {
    return NextResponse.json(
      { error: "Bon de commande introuvable." },
      { status: 404 }
    );
  }

  if (order.tenant_id !== tenantId) {
    return NextResponse.json(
      { error: "Bon de commande introuvable." },
      { status: 404 }
    );
  }

  if (!(await canWritePurchaseOrders(supabase, userId, order.tenant_id))) {
    return NextResponse.json(
      { error: "Cette action est réservée aux administrateurs et aux chiffreurs." },
      { status: 403 }
    );
  }

  if (order.status === "canceled") {
    return NextResponse.json(
      { error: "Les bons de commande annules n'acceptent plus de devis." },
      { status: 403 }
    );
  }

  const originalFilename = file.name || "fichier";
  const displayName = normalizeDisplayName(formData.get("name"), originalFilename);
  const safeFilename = sanitizeFilename(originalFilename);
  const storagePath = `purchase-orders/${id}/${randomUUID()}-${safeFilename}`;

  const { data: lastPositionData } = await supabase
    .from("purchase_order_devis")
    .select("position")
    .eq("purchase_order_id", id)
    .order("position", { ascending: false })
    .limit(1);

  const nextPosition = (lastPositionData?.[0]?.position ?? 0) + 1;

  const { error: uploadError } = await supabase.storage
    .from(DEVIS_BUCKET)
    .upload(storagePath, file, {
      contentType: getUploadContentType(file),
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json({ error: uploadError.message }, { status: 400 });
  }

  const { data: inserted, error: insertError } = await supabase
    .from("purchase_order_devis")
    .insert({
      purchase_order_id: id,
      user_id: userId,
      name: displayName,
      original_filename: originalFilename,
      storage_path: storagePath,
      file_size_bytes: file.size,
      mime_type: file.type || "application/octet-stream",
      position: nextPosition,
    })
    .select(
      "id, created_at, name, original_filename, storage_path, file_size_bytes, mime_type, position"
    )
    .single();

  if (insertError || !inserted) {
    await supabase.storage.from(DEVIS_BUCKET).remove([storagePath]);
    return NextResponse.json(
      { error: insertError?.message ?? "Impossible d'enregistrer le devis." },
      { status: 400 }
    );
  }

  const { data: signedData } = await supabase.storage
    .from(DEVIS_BUCKET)
    .createSignedUrl(inserted.storage_path, SIGNED_URL_TTL_SECONDS);

  const item = toDevisResponseItem(inserted, await browserStorageUrl(signedData?.signedUrl ?? null));

  return NextResponse.json({ item }, { status: 201 });
}
