import "server-only";

import { isApiKeyError } from "@/lib/ai/access/api-key-errors";
import { claudeKeyAccess } from "@/lib/ai/access/claude-api";
import { euroCentsForUsd, NANO_USD_PER_CENT, usdCentsForEuros } from "@/lib/ai/request-ceilings";
import { getTakeoffLevelCProcessingConfigForTenant } from "@/lib/takeoff/feature-flags";
import { assertTakeoffPayer, takeoffPaymentSettingsChanged } from "@/lib/takeoff/payment-mandate-server";
import { sheetLookError, sheetLookFailure, type SheetLookAccess } from "./access-server";
import type { CardPlan } from "./card-request-server";
import type { SheetCardLaunch } from "./contracts";

// A card is paid by the member's own Claude key. Its look holds the ceiling: no mandate is sealed, and the ledger of the
// takeoff never meets it.

type Payer = Pick<SheetLookAccess, "service" | "scope">;

/** An amount billed or announced in dollars, in euros and never below it. */
export const euroCentsOf = (nanoUsd: number) => euroCentsForUsd(Math.ceil(nanoUsd / NANO_USD_PER_CENT));

/** The price shown: what a card should cost, and the most it can, up to the next ten cents. */
export const cardPrice = ({ expectedNanoUsd, boundNanoUsd }: Pick<CardPlan, "expectedNanoUsd" | "boundNanoUsd">) => (
  { estimateEuroCents: euroCentsOf(expectedNanoUsd), ceilingEuroCents: Math.ceil(euroCentsOf(boundNanoUsd) / 10) * 10 });

/** The ceiling as it is sealed: rounded down once in dollars, it still covers the bound it was made from. */
export const sealedNanoUsd = (ceilingEuroCents: number) => usdCentsForEuros(ceilingEuroCents) * NANO_USD_PER_CENT;

/** The most the company allows for a card. One that could not be read refuses: the default may be far above it. */
async function companyMaximum({ service, scope }: Payer) {
  const { maxCostCents } = await getTakeoffLevelCProcessingConfigForTenant(scope.tenantId, { supabase: service,
    failedRead: () => sheetLookFailure({ message: "" }, "Impossible de lire le montant maximal de votre entreprise. Réessayez.") });
  return maxCostCents * NANO_USD_PER_CENT;
}

/** What the screen shows of the payment: the member's key, or null when none can be used here; and the most the company allows. */
export async function offerSheetLookPayment({ service, scope }: Payer) {
  await assertTakeoffPayer(service, scope);
  const [key, maximumNanoUsd] = await Promise.all([claudeKeyAccess().state(scope).catch(() => null), companyMaximum({ service, scope })]);
  return { connectionId: key?.status === "saved" ? key.connection.connectionId : null, maximumNanoUsd };
}

/** The key and the ceiling as the person confirmed them, or a refusal when either is no longer what they saw. Writes nothing. */
export async function confirmSheetLookPayment({ service, scope }: Payer, shown: Pick<SheetCardLaunch, "expectedConnectionId" | "ceilingEuroCents">) {
  await assertTakeoffPayer(service, scope);
  const key = await claudeKeyAccess().state(scope).catch((error: unknown) => {
    throw isApiKeyError(error) ? sheetLookError("TAKEOFF_LOOKS_KEY_REQUIRED", error.message) : error;
  });
  if (key.status !== "saved") throw sheetLookError("TAKEOFF_LOOKS_KEY_REQUIRED", key.status === "unavailable" ? key.message : undefined);
  const { connectionId, version } = key.connection;
  if (connectionId !== shown.expectedConnectionId) throw takeoffPaymentSettingsChanged("Votre clé Claude a changé : affichez de nouveau le prix.");
  const ceilingNanoUsd = sealedNanoUsd(shown.ceilingEuroCents);
  if (ceilingNanoUsd > await companyMaximum({ service, scope })) throw sheetLookError("TAKEOFF_LOOKS_OVER_COMPANY_MAXIMUM");
  return { connection: { id: connectionId, version }, ceilingNanoUsd };
}
