import "server-only";

import { aiCeiling, usdCentsForEuros, type CeilingSource } from "@/lib/ai/request-ceilings";
import { createHash } from "node:crypto";

import type { AiBillingSource } from "@/lib/ai/access/contracts";
import { getChatGptHostId, type ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { readAiRequestDefaultSource, readAiRequestOptions, resolveAiRequest } from "@/lib/ai/request-settings-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getTakeoffLevelCProcessingConfigForTenant } from "@/lib/takeoff/feature-flags";
import { deriveDeterministicJobId } from "@/lib/takeoff/job-creation-input";
import { TAKEOFF_NANO_USD_PER_CENT, takeoffLaunchPaymentChoiceSchema, type TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { assertTakeoffPayer, takeoffPaymentHostId, takeoffApiMandateSchema, takeoffPaymentError, takeoffPaymentSettingsChanged,
  type TakeoffApiMandate, type TakeoffPaymentScope } from "@/lib/takeoff/payment-mandate-server";
import type { TakeoffExecutionSelection } from "@/lib/takeoff/preparation";
import type { ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";

type Service = ReturnType<typeof createServiceRoleClient>;
const requestCostCents = (tenantMax: number, connection?: CeilingSource | null) =>
  Math.min(tenantMax, aiCeiling("takeoff", connection) / TAKEOFF_NANO_USD_PER_CENT);
const policy = { allowedSources: ["chatgpt_plan", "personal_api_key"] } as const;

export function takeoffSelectionFingerprint(selection: TakeoffExecutionSelection) {
  return createHash("sha256").update(JSON.stringify([selection.profileId, selection.hostId, selection.model,
    selection.reasoningEffort, selection.authorizationId ?? null, ...(selection.source ? [selection.source] : [])])).digest("hex");
}

/**
 * What the takeoff screens offer a payer. The plan's models come from the catalogue this process already holds unless
 * the member asks to reload them (`live`): opening a screen never waits for ChatGPT. `planSetting` is what a request
 * sent without a choice pins, as on the profile.
 */
export async function readTakeoffPaymentOptions(scope: TakeoffPaymentScope, planCatalogue: "live" | "cached" = "cached") {
  const service = createServiceRoleClient();
  await assertTakeoffPayer(service, scope);
  const [{ defaultSource, options }, { readLocalChatGptSubscription }, budget] = await Promise.all([
    readAiRequestOptions(scope, policy, planCatalogue), import("@/lib/ai/chatgpt-takeoff"),
    getTakeoffLevelCProcessingConfigForTenant(scope.tenantId, { supabase: service }),
  ]);
  const plan = await readLocalChatGptSubscription(scope);
  return { defaultSource, options, chatGptConnectionId: plan.selection?.authorizationId ?? null,
    ...(options.personal_api_key?.ok && { tenantMaxCostCents: budget.maxCostCents }),
    maxCostCents: options.personal_api_key?.ok
      ? requestCostCents(budget.maxCostCents, options.personal_api_key.connection) : budget.maxCostCents,
    planSetting: plan.selection ? { model: plan.selection.model, reasoningEffort: plan.selection.reasoningEffort } : null };
}

/** A new, implicit local launch may only spend a subscription that is still the default. */
export async function assertImplicitTakeoffPlan(owner: Pick<TakeoffPaymentScope, "tenantId" | "userId">) {
  if (await readAiRequestDefaultSource(owner) !== "chatgpt_plan") {
    throw takeoffPaymentSettingsChanged("La source IA a changé. Rechargez les réglages du métré avant de confirmer.");
  }
}

export type ResolvedTakeoffPayment = {
  selection: TakeoffExecutionSelection & { authorizationId: string; source: AiBillingSource };
  preferences: ChatGptPreferences; apiMandate?: TakeoffApiMandate;
};

/** What a member's key may spend, `maxCostCents` (US) at most, under the digest of its own content. Writes nothing. */
export async function takeoffApiMandate(scope: TakeoffPaymentScope,
  { preferences, connection }: { preferences: ChatGptPreferences; connection: { id: string; version: number } }, maxCostCents: number) {
  const mandate = takeoffApiMandateSchema.parse({ ...preferences, connectionId: connection.id, connectionVersion: connection.version,
    hostId: takeoffPaymentHostId(await getChatGptHostId()), maxTokens: null, maxNanoUsd: maxCostCents * TAKEOFF_NANO_USD_PER_CENT });
  // The exact same object produces the same brief-notice digest at preview and confirmation.
  return { mandate, id: deriveDeterministicJobId(scope.tenantId, JSON.stringify([scope.projectId.toLowerCase(), scope.userId, mandate])) };
}

/**
 * Resolve inside the authenticated gesture; it writes nothing. Only the opaque mandate reference goes in public
 * snapshots. A key's mandate is content-addressed here and recorded by `sealTakeoffPayment`, once nothing can refuse the
 * gesture any more.
 */
export async function resolveTakeoffPayment(scope: TakeoffPaymentScope, input: TakeoffPaymentChoice,
  service: Service): Promise<ResolvedTakeoffPayment> {
  const choice = takeoffLaunchPaymentChoiceSchema.parse(input);
  await assertTakeoffPayer(service, scope);
  const { expectedConnectionId, expectedMaxCostCents, useProfile, customCeiling, ...settings } = choice;
  const confirmsKey = choice.source === "personal_api_key" || (!choice.source && expectedMaxCostCents !== undefined);
  const requested = useProfile ? { source: settings.source } : settings;
  const resolved = await resolveAiRequest(scope, useProfile || customCeiling ? { ...policy, sourcePolicy: "profile" } : policy,
    confirmsKey ? { ...requested, expectedConnectionId } : requested);
  if (!resolved.ok) throw takeoffPaymentSettingsChanged(resolved.message);
  if (useProfile && (resolved.preferences.model !== settings.model || resolved.preferences.reasoningEffort !== settings.effort)) {
    throw takeoffPaymentSettingsChanged("Le modèle ou l’effort de Mon profil a changé. Rechargez les réglages du métré.");
  }
  if (resolved.source === "chatgpt_plan") {
    if (customCeiling) throw takeoffPaymentSettingsChanged("Un plafond personnalisé nécessite votre clé API OpenAI.");
    const { readLocalChatGptSubscription } = await import("@/lib/ai/chatgpt-takeoff");
    const plan = await readLocalChatGptSubscription(scope, undefined, resolved.preferences);
    if (!plan.selection || plan.selection.authorizationId !== expectedConnectionId) {
      throw takeoffPaymentSettingsChanged("La connexion ChatGPT a changé. Rechargez les réglages du métré.");
    }
    return { selection: { ...plan.selection, source: "chatgpt_plan", hostId: takeoffPaymentHostId(plan.selection.hostId) }, preferences: resolved.preferences };
  }
  if (!resolved.connection || (resolved.connection.offerId ?? resolved.connection.id) !== expectedConnectionId) {
    throw takeoffPaymentSettingsChanged("La connexion OpenAI a changé. Rechargez les réglages du métré.");
  }
  const config = await getTakeoffLevelCProcessingConfigForTenant(scope.tenantId, { supabase: service });
  const defaultCost = requestCostCents(config.maxCostCents, resolved.connection);
  const requestedCost = customCeiling ? usdCentsForEuros(customCeiling.euroCents) : defaultCost;
  if ((customCeiling && customCeiling.expectedDefaultCostCents !== defaultCost)
      || expectedMaxCostCents !== requestedCost || requestedCost > config.maxCostCents) {
    throw takeoffPaymentSettingsChanged("Le plafond du métré a changé. Rechargez les réglages du métré avant de confirmer.");
  }
  const { id, mandate } = await takeoffApiMandate(scope, { preferences: resolved.preferences, connection: resolved.connection }, requestedCost);
  return { selection: { source: "personal_api_key", profileId: id, authorizationId: id, hostId: mandate.hostId,
    model: "personal_api_key", reasoningEffort: null }, preferences: resolved.preferences, apiMandate: mandate };
}

/**
 * Record a key's mandate, immediately before the call that creates the request, the job or the confirmed preparation
 * naming it: every check that can refuse the gesture has passed. The row is the mandate's content under its own digest
 * (sealing it twice changes nothing) and spends nothing alone: a call is reserved only by a job of an admitted request
 * that names it. The plan needs no mandate.
 */
export async function sealTakeoffPayment(scope: TakeoffPaymentScope, payment: Pick<ResolvedTakeoffPayment, "selection" | "apiMandate"> | null | undefined,
  service: Service) {
  if (payment?.apiMandate) await sealTakeoffApiMandate(scope, { id: payment.selection.authorizationId, mandate: payment.apiMandate }, service);
}

export async function sealTakeoffApiMandate(scope: TakeoffPaymentScope, { id, mandate }: { id: string; mandate: TakeoffApiMandate }, service: Service) {
  const { error } = await service.rpc("seal_takeoff_api_mandate", {
    p_id: id, p_tenant_id: scope.tenantId, p_project_id: scope.projectId, p_payer_id: scope.userId, p_settings: mandate,
  });
  if (error) throw takeoffPaymentError("Impossible d’enregistrer le mandat de paiement du métré.");
}

export async function assertTakeoffPaymentMatches(owner: ChatGptOwner, projectId: string,
  snapshot: unknown, choice?: TakeoffPaymentChoice) {
  if (!choice) return;
  const { selection } = await resolveTakeoffPayment({ ...owner, projectId }, choice, createServiceRoleClient());
  const pinned = (snapshot as { execution_selection?: TakeoffExecutionSelection } | null)?.execution_selection;
  if (!pinned || takeoffSelectionFingerprint(pinned) !== takeoffSelectionFingerprint(selection)) {
    throw takeoffPaymentSettingsChanged("Confirmez de nouveau la préparation avec les réglages de paiement que vous avez choisis.");
  }
}
