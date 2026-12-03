/**
 * Limits of an online checkout that the basket checks in the browser, without zod: the basket loads this module, and
 * checkout-contracts.ts builds the request schemas on it and re-exports it.
 */

export const checkoutOrderLimit = 20;
/** `integer` column of the shared charges. */
export const CHECKOUT_CENTS_MAX = 2_147_483_647;

/** An amount the checkout accepts for shipping or a discount: whole cents, from 0 to the column's maximum. */
export function isCheckoutCents(value: number | null): value is number {
  return value !== null && Number.isInteger(value) && value >= 0 && value <= CHECKOUT_CENTS_MAX;
}
