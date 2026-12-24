import { readAllRows } from "@/lib/supabase/read-all";
import { NextResponse } from "next/server";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { jsonApiError } from "@/lib/http/api-response";
import { readWritablePurchaseOrder } from "@/lib/purchase-orders/writable-order-server";

type ReorderRequestBody = {
  orderedIds: string[];
};

export async function PATCH(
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

  let body: ReorderRequestBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const { orderedIds } = body;

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return NextResponse.json(
      { error: "orderedIds must be a non-empty array" },
      { status: 400 }
    );
  }

  const uniqueOrderedIds = new Set(orderedIds);
  if (uniqueOrderedIds.size !== orderedIds.length) {
    return NextResponse.json(
      { error: "orderedIds doit contenir des identifiants uniques." },
      { status: 400 }
    );
  }

  const { order, response } = await readWritablePurchaseOrder(context, id);
  if (response) return response;

  if (order.status === "canceled") {
    return NextResponse.json(
      { error: "Les bons de commande annules ne peuvent plus être reordonnes." },
      { status: 403 }
    );
  }

  const { data: existingDevis, error: fetchError } = await readAllRows(() => supabase
    .from("purchase_order_devis")
    .select("id", { count: "exact" })
    .eq("purchase_order_id", id));

  if (fetchError) {
    return NextResponse.json({ error: "Impossible de lire les devis de la commande. Réessayez." }, { status: 400 });
  }

  const existing = existingDevis ?? [];
  const existingIds = new Set(existing.map((d) => d.id));

  if (existing.length === 0) {
    return NextResponse.json(
      { error: "Aucun devis à reordonner pour cette commande." },
      { status: 400 }
    );
  }

  if (orderedIds.length !== existing.length) {
    return NextResponse.json(
      { error: "La liste de reordonnancement est incomplete." },
      { status: 400 }
    );
  }

  for (const devisId of orderedIds) {
    if (!existingIds.has(devisId)) {
      return NextResponse.json(
        { error: `Devis ${devisId} non trouve dans cette commande.` },
        { status: 400 }
      );
    }
  }

  const { data: updatedCount, error: reorderError } = await supabase.rpc(
    "reorder_purchase_order_devis",
    {
      target_purchase_order_id: id,
      ordered_devis_ids: orderedIds,
    }
  );

  if (reorderError) {
    return NextResponse.json({ error: "Impossible de changer l’ordre des devis. Réessayez." }, { status: 400 });
  }

  if ((updatedCount ?? 0) !== orderedIds.length) {
    return NextResponse.json(
      { error: "La liste de reordonnancement est desynchronisee." },
      { status: 409 }
    );
  }

  return NextResponse.json({ success: true });
}
