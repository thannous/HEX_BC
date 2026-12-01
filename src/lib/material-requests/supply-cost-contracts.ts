import { z } from "zod";

/**
 * The supply cost of an affaire (TI-691, lot 2 « l'achat », delivery 4), as public.affaire_supply_cost answers it:
 * per supply type, the supply budget of the version the client accepted, face to what the affaire's orders cost.
 * Amounts are integer cents. budget_cents is null when no version is accepted: there is no budget then.
 */

const ROW_KINDS = ["supply_type", "unclassified", "shipping_discount"] as const;

/** Integer cents, refused beyond the safe integers rather than rounded silently. */
const cents = z.number().int().refine(Number.isSafeInteger, "montant hors des entiers sûrs");
const forecastRow = z.object({
  item_id: z.uuid(),
  title: z.string(),
  product_id: z.uuid().nullable(),
  unit: z.string().nullable(),
  remaining: z.number().nonnegative().nullable(),
  base_cents: cents.nullable(),
  supplier: z.string().nullable(),
  reference: z.string().nullable(),
  purchase_qty: z.number().nonnegative().nullable(),
  purchase_unit: z.string().nullable(),
  price_cents: cents.nullable(),
  overrun_cents: cents.positive().nullable(),
  reason: z.string().nullable(),
});

const supplyForecast = z.object({
  available: z.boolean(),
  order_scope: z.enum(["all", "own"]).optional(),
  rows: z.array(forecastRow),
});
export type SupplyForecast = z.infer<typeof supplyForecast>;

/** The three amounts of a row, and of the totals. */
export type AffaireSupplyCostAmounts = {
  /** The accepted version's supply cost of these lines; null without accepted version. */
  budget_cents: number | null;
  /** Confirmed and received orders, at their real price. */
  ordered_cents: number;
  /** Drafts and sent orders, at their stored HT price. */
  pending_cents: number;
};

export type AffaireSupplyCostRow = AffaireSupplyCostAmounts & {
  kind: (typeof ROW_KINDS)[number];
  supply_type_id: string | null;
  code: string | null;
  name: string | null;
};

export type AffaireSupplyCost = {
  forecast?: SupplyForecast | null;
  budget_version: {
    id: string;
    version_number: number;
    variant_label: string | null;
    title: string | null;
    /** How many versions of the affaire are accepted; the highest number makes the budget. */
    accepted_count: number;
  } | null;
  rows: AffaireSupplyCostRow[];
  totals: AffaireSupplyCostAmounts;
  not_counted: {
    /** Compatibility field for clients that read the former estimate-order count. */
    estimate_orders: number;
    /** Unresolved orders excluded from the cost that the caller is allowed to read. */
    unresolved_orders: number;
  };
};

const amounts = { budget_cents: cents.nullable(), ordered_cents: cents, pending_cents: cents };

export const affaireSupplyCostSchema: z.ZodType<AffaireSupplyCost> = z.object({
  forecast: supplyForecast.nullable().optional(),
  budget_version: z.object({
    id: z.string().uuid(),
    version_number: z.number().int().min(1),
    variant_label: z.string().nullable(),
    title: z.string().nullable(),
    accepted_count: z.number().int().min(1),
  }).nullable(),
  rows: z.array(z.object({
    kind: z.enum(ROW_KINDS),
    supply_type_id: z.string().uuid().nullable(),
    code: z.string().nullable(),
    name: z.string().nullable(),
    ...amounts,
  })),
  totals: z.object(amounts),
  not_counted: z.object({
    estimate_orders: z.number().int().min(0),
    unresolved_orders: z.number().int().min(0),
  }),
});
