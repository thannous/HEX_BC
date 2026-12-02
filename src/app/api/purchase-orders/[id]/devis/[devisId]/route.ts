import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import { NextResponse } from "next/server";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { jsonApiError } from "@/lib/http/api-response";
import {
  canWritePurchaseOrders,
  getAccessiblePurchaseOrderOrNull,
} from "@/lib/purchase-orders/access";
import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";
import { toDevisResponseItem } from "@/lib/purchase-orders/devis-response";
import { DEVIS_BUCKET } from "@/lib/storage/buckets";

const SIGNED_URL_TTL_SECONDS = 60 * 10;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; devisId: string }> }
) {
  const { id, devisId } = await params;
  let context;
  try {
    context = await getAuthenticatedTenantContext();
  } catch (error) {
    return jsonApiError(error);
  }

  const { supabase, userId, tenantId } = context;

  let payload: { name?: string };
  try {
    payload = (await request.json()) as { name?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  if (!name) {
    return NextResponse.json(
      { error: "Le nom du devis est obligatoire." },
      { status: 400 }
    );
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

  const { data: updated, error: updateError } = await supabase
    .from("purchase_order_devis")
    .update({ name })
    .eq("id", devisId)
    .eq("purchase_order_id", id)
    .select(
      "id, created_at, name, original_filename, storage_path, file_size_bytes, mime_type, position"
    )
    .single();

  if (updateError || !updated) {
    return NextResponse.json(
      { error: "Devis introuvable." },
      { status: 404 }
    );
  }

  const { data: signedData } = await supabase.storage
    .from(DEVIS_BUCKET)
    .createSignedUrl(updated.storage_path, SIGNED_URL_TTL_SECONDS);

  const item = toDevisResponseItem(updated, await browserStorageUrl(signedData?.signedUrl ?? null));

  return NextResponse.json({ item });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; devisId: string }> }
) {
  const { id, devisId } = await params;
  let context;
  try {
    context = await getAuthenticatedTenantContext();
  } catch (error) {
    return jsonApiError(error);
  }

  const { supabase, userId, tenantId } = context;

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

  const { data: devis, error: devisError } = await supabase
    .from("purchase_order_devis")
    .select("id, storage_path")
    .eq("id", devisId)
    .eq("purchase_order_id", id)
    .single();

  if (devisError || !devis) {
    return NextResponse.json({ error: "Devis introuvable." }, { status: 404 });
  }

  // TI-691: the proof of a confirmed order is kept (its foreign key refuses the row); say so before the file is
  // removed, or the confirmation would name a document without its file.
  const { data: proofs, error: proofError } = await supabase
    .from("purchase_order_confirmations")
    .select("purchase_order_id")
    .eq("document_id", devisId)
    .limit(1);

  if (proofError) {
    return NextResponse.json({ error: "Impossible de vérifier ce document. Réessayez." }, { status: 400 });
  }
  if (proofs && proofs.length > 0) {
    return NextResponse.json(
      { error: "Ce document prouve la commande confirmée : il ne peut pas être supprimé." },
      { status: 409 }
    );
  }

  const { error: removeError } = await supabase.storage
    .from(DEVIS_BUCKET)
    .remove([devis.storage_path]);

  if (removeError) {
    // A confirmation committed since the check above: the database keeps the file of a proof.
    if (removeError.message.includes("PURCHASE_ORDER_PROOF_FILE_KEPT")) {
      return NextResponse.json(
        { error: "Ce document prouve la commande confirmée : il ne peut pas être supprimé." },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: removeError.message }, { status: 400 });
  }

  const { error: deleteError } = await supabase
    .from("purchase_order_devis")
    .delete()
    .eq("id", devisId)
    .eq("purchase_order_id", id);

  if (deleteError) {
    return NextResponse.json({ error: deleteError.message }, { status: 400 });
  }

  return NextResponse.json({ success: true });
}
