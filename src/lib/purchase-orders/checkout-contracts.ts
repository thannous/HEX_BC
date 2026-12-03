import { z } from "zod";

import { CHECKOUT_CENTS_MAX, checkoutOrderLimit } from "@/lib/purchase-orders/checkout-limits";

export { checkoutOrderLimit } from "@/lib/purchase-orders/checkout-limits";
export const checkoutDiscoveryPageSize = 30;
export const checkoutSelectionSchema = z.array(z.uuid()).max(checkoutOrderLimit);
export const checkoutOffsetSchema = z.coerce.number().int().nonnegative();
export const checkoutCents = z.number().int().min(0).max(CHECKOUT_CENTS_MAX);

export const checkoutRevisionSchema = z.strictObject({ edit_revision: z.number().int().nonnegative() });
export const shareCheckoutChargesSchema = z.strictObject({
  orders: z.array(checkoutRevisionSchema.extend({ id: z.uuid(), article_total_cents: z.number().int().nonnegative().optional() }))
    .min(2).max(checkoutOrderLimit),
  shipping_cents: checkoutCents,
  discount_cents: checkoutCents,
});
export const sharedCheckoutChargesSchema = z.object({
  orders: z.array(z.object({
    id: z.uuid(), edit_revision: z.number().int().nonnegative(), total_ht_cents: z.number().int().nonnegative(),
    shipping_cents: checkoutCents, discount_cents: checkoutCents, pending_discount_cents: checkoutCents,
  })),
});

const checkoutBasketArticle = z.object({
  designation: z.string(), reference: z.string().nullable(), quantity: z.number(), unit: z.string().nullable(),
  productUrl: z.string().nullable(),
  packaging: z.object({ label: z.string(), quantity: z.number(), unit: z.string() }).nullable(),
});
export const purchaseOrderCheckoutSchema = z.object({
  initial_id: z.uuid(), supplier: z.string(), currency: z.string().length(3), grouped: z.boolean(),
  complete_group: z.boolean(), next_offset: z.number().int().nonnegative().nullable(),
  shipping_cents: checkoutCents, discount_cents: checkoutCents,
  orders: z.array(z.object({
    id: z.uuid(), edit_revision: z.number().int().nonnegative(), reference: z.string(),
    project_id: z.uuid(), project_name: z.string(), status: z.string(), article_total_cents: z.number().int().nonnegative().nullable(),
    checkout_article_total_cents: z.number().int().nonnegative().nullable(),
    articles: z.array(checkoutBasketArticle),
  })),
});
export type PurchaseOrderCheckout = z.infer<typeof purchaseOrderCheckoutSchema>;
