import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { readJsonBody } from "@/lib/http/json-body";
import { idParamsSchema } from "@/lib/http/request";
import { checkoutOffsetSchema, checkoutRevisionSchema, checkoutSelectionSchema, shareCheckoutChargesSchema } from "@/lib/purchase-orders/checkout-contracts";
import { detachPurchaseOrderCheckout, readPurchaseOrderCheckout, sharePurchaseOrderCheckoutCharges } from "@/lib/purchase-orders/checkout-server";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const { id } = idParamsSchema.parse(await params);
    const query = new URL(request.url).searchParams;
    const selection = query.get("orders");
    const orders = checkoutSelectionSchema.parse(selection ? selection.split(",") : []);
    const offset = checkoutOffsetSchema.parse(query.get("offset") ?? 0);
    return ok(await readPurchaseOrderCheckout(id, orders, offset));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const { id } = idParamsSchema.parse(await params);
    const input = shareCheckoutChargesSchema.parse(await readJsonBody(request));
    if (!input.orders.some((order) => order.id === id)) throw badRequest("Le bon ouvert doit faire partie de la répartition.");
    return ok(await sharePurchaseOrderCheckoutCharges(input));
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const { id } = idParamsSchema.parse(await params);
    const input = checkoutRevisionSchema.parse(await readJsonBody(request));
    return ok(await detachPurchaseOrderCheckout(id, input.edit_revision));
  } catch (error) {
    return toErrorResponse(error);
  }
}
