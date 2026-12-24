import { NextResponse } from "next/server";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { jsonApiError } from "@/lib/http/api-response";
import { drainProcurementStorageCleanupOutbox } from "@/lib/procurement/storage-cleanup-outbox";
import { computeTotalsFromInputs, OrderTotalNegativeError } from "@/lib/order-calculations";
import { updatePurchaseOrderSchema, purchaseOrderWriteReceiptSchema } from "@/lib/purchase-orders/schemas";
import { readWritablePurchaseOrder } from "@/lib/purchase-orders/writable-order-server";
import { purchaseOrderInputError, purchaseOrderWriteError, toPurchaseOrderLinePayload } from "@/lib/purchase-orders/write";
import type { Json } from "@/types/database";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let context;
  let payload;
  try {
    [context, payload] = await Promise.all([
      getAuthenticatedTenantContext(),
      request.json().catch(() => null),
    ]);
  } catch (error) {
    return jsonApiError(error);
  }

  const { supabase } = context;

  const { order, response } = await readWritablePurchaseOrder(context, id);
  if (response) return response;

  if (order.status !== "draft") {
    return NextResponse.json(
      { error: "Seuls les bons de commande en brouillon peuvent être modifiés." },
      { status: 403 }
    );
  }

  const parsed = updatePurchaseOrderSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: purchaseOrderInputError(parsed.error.issues) }, { status: 400 });
  }
  const input = parsed.data;
  const header: Record<string, Json> = {};
  if (input.supplierId !== undefined) header.supplier_id = input.supplierId;
  if (input.manualDelivery) header.manual_delivery = input.manualDelivery;
  // The database checks that a site sent is active: the order keeps its own, archived since, only if it is not sent.
  if (input.deliverySiteId !== undefined && input.deliverySiteId !== order.delivery_site_id) header.delivery_site_id = input.deliverySiteId;
  if (input.expectedDeliveryDate !== undefined) header.expected_delivery_date = input.expectedDeliveryDate;
  if (input.notes !== undefined) header.notes = input.notes || null;
  try {
    // A friendly check before the database, only when every line's lot is known: an existing line sent without its
    // lot keeps its own (a request line priced for 1 000), which only the database reads. It has the last word either
    // way (PURCHASE_ORDER_TOTAL_NEGATIVE, PURCHASE_ORDER_AMOUNT_OUT_OF_RANGE).
    if (input.items?.every((item) => !item.id || item.pricePer !== undefined)) computeTotalsFromInputs(input.items.map((item) => ({
      quantity: item.quantity, unitPriceHtCents: item.unitPriceCents, taxRateBp: item.taxRateBp,
      pricePer: item.pricePer, kind: item.lineKind,
    })));
  } catch (error) {
    return NextResponse.json({
      error: error instanceof OrderTotalNegativeError ? error.message : "Le montant dépasse la capacité d'une commande.",
    }, { status: 400 });
  }
  const { data, error } = await supabase.rpc("replace_purchase_order_draft", {
    p_order_id: id,
    p_header_patch: header,
    p_items: input.items?.map(toPurchaseOrderLinePayload) ?? null,
    p_expected_revision: input.expectedRevision,
  });
  if (error) {
    const failure = purchaseOrderWriteError(error);
    return NextResponse.json(
      { error: failure.message, ...(failure.code === "PURCHASE_ORDER_DRAFT_NOT_EDITABLE" ? {} : { code: failure.code }) },
      { status: failure.status }
    );
  }
  const receipt = purchaseOrderWriteReceiptSchema.safeParse(data);
  if (!receipt.success || receipt.data.id !== id.toLowerCase()) {
    return NextResponse.json({ error: "Réponse de sauvegarde invalide. Rechargez la commande avant de réessayer." }, { status: 500 });
  }
  return NextResponse.json({ success: true, id: receipt.data.id, editRevision: receipt.data.edit_revision });
}

export async function DELETE(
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

  const { order, response } = await readWritablePurchaseOrder(context, id);
  if (response) return response;

  if (order.status !== "draft") {
    return NextResponse.json(
      { error: "Seuls les bons de commande en brouillon peuvent être supprimés." },
      { status: 403 }
    );
  }

  const { error: deleteError } = await supabase.rpc(
    "delete_purchase_order_draft_atomic",
    { p_order_id: id }
  );

  if (deleteError) {
    if (deleteError.message.includes("PURCHASE_ORDER_DRAFT_NOT_DELETABLE")) {
      return NextResponse.json(
        { error: "Seuls les bons de commande en brouillon peuvent être supprimés." },
        { status: 403 }
      );
    }

    return NextResponse.json({ error: "Impossible de supprimer la commande. Réessayez." }, { status: 400 });
  }

  try {
    await drainProcurementStorageCleanupOutbox({
      tenantId: order.tenant_id,
      limit: 25,
    });
  } catch (error) {
    console.error("Purchase order Storage cleanup drain failed", {
      orderId: id,
      tenantId: order.tenant_id,
      error,
    });
  }

  return NextResponse.json({ success: true });
}
