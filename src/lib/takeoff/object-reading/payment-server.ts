import "server-only";

import { AI_EXCHANGE_RATE, euroCentsForUsd, NANO_USD_PER_CENT, usdCentsForEuros } from "@/lib/ai/request-ceilings";
import { getChatGptHostId } from "@/lib/ai/chatgpt-local-store";
import { readAiRequestOptions, resolveAiRequest } from "@/lib/ai/request-settings-server";
import { getTakeoffLevelCProcessingConfigForTenant } from "@/lib/takeoff/feature-flags";
import { assertTakeoffApiConnection, assertTakeoffPayer, readTakeoffApiMandate, takeoffPaymentHostId, takeoffPaymentSettingsChanged,
  type TakeoffApiMandate } from "@/lib/takeoff/payment-mandate-server";
import { sealTakeoffApiMandate, takeoffApiMandate } from "@/lib/takeoff/payment-server";
import { objectReadingError, type ObjectReadingAccess } from "./access-server";
import { roundCeiling, type ObjectReadingLaunch } from "./contracts";
import { OBJECT_READER, type ReadingEstimate } from "./reader";

// A reading is paid by the member's own OpenAI key, never by the ChatGPT plan: the plan reads one zone at a time and does
// not say what it used.

const KEY_ONLY = { allowedSources: ["personal_api_key"] } as const;
type Scope = Pick<ObjectReadingAccess, "service" | "scope">;
export type ObjectReadingPayment = { id: string; mandate: TakeoffApiMandate };

async function companyMaxUsdCents({ service, scope }: Scope) {
  return (await getTakeoffLevelCProcessingConfigForTenant(scope.tenantId, { supabase: service })).maxCostCents;
}

const euroCents = (nanoUsd: number) => euroCentsForUsd(Math.ceil(nanoUsd / NANO_USD_PER_CENT));
/** The price expected, as it is shown. */
export const estimateEuroCents = ({ expectedNanoUsd }: ReadingEstimate) => euroCents(expectedNanoUsd);

/** What the screen shows of the payment before it is confirmed. A ceiling in euros is rounded down once in dollars, when it is sealed. */
export async function offerObjectReadingPayment(access: Scope, estimate: ReadingEstimate) {
  await assertTakeoffPayer(access.service, access.scope);
  const [{ options: { personal_api_key: key } }, maxUsdCents] = await Promise.all([readAiRequestOptions(access.scope, KEY_ONLY), companyMaxUsdCents(access)]);
  const model = key?.ok ? key.models.find(({ id }) => id === OBJECT_READER.model) : undefined;
  if (!key?.ok || !key.connection || !model?.reasoningEfforts.includes(OBJECT_READER.effort)) throw objectReadingError("TAKEOFF_OBJECTS_KEY_REQUIRED");
  // The largest amount in euros that the company's maximum still covers once in dollars.
  const maxCeilingEuroCents = Math.ceil(((maxUsdCents + 1) * 10_000) / AI_EXCHANGE_RATE.usdPerTenThousandEur) - 1;
  return { connectionId: key.connection.id, estimateEuroCents: estimateEuroCents(estimate),
    ceilingEuroCents: Math.min(roundCeiling(euroCents(estimate.ceilingNanoUsd)), maxCeilingEuroCents), maxCeilingEuroCents };
}

/** The key and the ceiling as the person confirmed them, or a refusal when either is no longer what they saw. Writes nothing. */
export async function confirmObjectReadingPayment(access: Scope, shown: Pick<ObjectReadingLaunch, "expectedConnectionId" | "ceilingEuroCents">): Promise<ObjectReadingPayment> {
  await assertTakeoffPayer(access.service, access.scope);
  const resolved = await resolveAiRequest(access.scope, KEY_ONLY, { source: "personal_api_key", model: OBJECT_READER.model, effort: OBJECT_READER.effort,
    expectedConnectionId: shown.expectedConnectionId });
  if (!resolved.ok) throw takeoffPaymentSettingsChanged(resolved.message);
  if (!resolved.connection) throw objectReadingError("TAKEOFF_OBJECTS_KEY_REQUIRED");
  const ceilingUsdCents = usdCentsForEuros(shown.ceilingEuroCents);
  if (ceilingUsdCents > await companyMaxUsdCents(access)) throw objectReadingError("TAKEOFF_OBJECTS_CEILING_TOO_HIGH");
  return takeoffApiMandate(access.scope, { preferences: resolved.preferences, connection: resolved.connection }, ceilingUsdCents);
}

export const sealObjectReadingPayment = ({ service, scope }: Scope, payment: ObjectReadingPayment) => sealTakeoffApiMandate(scope, payment, service);

/** The payment a reading already has, while its key is still the member's on this machine. */
export async function readObjectReadingPayment({ service, scope }: Scope, mandateId: string): Promise<ObjectReadingPayment> {
  await assertTakeoffPayer(service, scope);
  const mandate = await readTakeoffApiMandate(service, scope, { authorizationId: mandateId, hostId: takeoffPaymentHostId(await getChatGptHostId()) });
  await assertTakeoffApiConnection(scope, mandate);
  return { id: mandateId, mandate };
}
