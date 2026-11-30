import { z } from "zod";

export const checkoutOrderLimit = 20;
export const checkoutCents = z.number().int().min(0).max(2_147_483_647);

export const shareCheckoutChargesSchema = z.strictObject({
  orders: z.array(z.strictObject({ id: z.uuid(), edit_revision: z.number().int().nonnegative() })).min(2).max(checkoutOrderLimit),
  shipping_cents: checkoutCents,
  discount_cents: checkoutCents,
});
export const sharedCheckoutChargesSchema = z.object({
  orders: z.array(z.object({
    id: z.uuid(), edit_revision: z.number().int().nonnegative(), total_ht_cents: z.number().int().nonnegative(),
    shipping_cents: checkoutCents, discount_cents: checkoutCents,
  })),
});

const checkoutBasketArticle = z.object({
  designation: z.string(), reference: z.string().nullable(), quantity: z.number(), unit: z.string().nullable(),
  productUrl: z.string().nullable(),
  packaging: z.object({ label: z.string(), quantity: z.number(), unit: z.string() }).nullable(),
});
export const purchaseOrderCheckoutSchema = z.object({
  initial_id: z.uuid(), supplier: z.string(), currency: z.string().length(3), grouped: z.boolean(),
  shipping_cents: checkoutCents, discount_cents: checkoutCents,
  orders: z.array(z.object({
    id: z.uuid(), edit_revision: z.number().int().nonnegative(), reference: z.string(),
    project_id: z.uuid(), project_name: z.string(), status: z.string(), article_total_cents: z.number().int().nonnegative(),
    articles: z.array(checkoutBasketArticle),
  })),
});
export type PurchaseOrderCheckout = z.infer<typeof purchaseOrderCheckoutSchema>;
