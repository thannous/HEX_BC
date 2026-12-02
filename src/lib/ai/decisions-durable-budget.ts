import "server-only";

import { z } from "zod";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

const RPC_TIMEOUT_MS = 5_000;
const MAX_POSTGRES_INTEGER = 2_147_483_647;
const UNAVAILABLE = {
  refused: "Le plafond de jetons Decisions est indisponible. Réessayez plus tard.",
} as const;

const reservationSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("reserved"), reservation_id: z.uuid() }),
  z.object({ status: z.literal("scope_limit") }),
  z.object({ status: z.literal("member_limit") }),
]);

type BudgetLimits = {
  usageKey: string;
  scopeLimit: number;
  memberLimit: number;
  scopeLimitReason?: string;
};

type DecisionsUsage = { total_tokens: number } | null;
type DurableDecisionsCall = { refused: string } | { finish(usage: DecisionsUsage): Promise<void> };

async function settleReservation(
  client: ReturnType<typeof createServiceRoleClient>,
  reservationId: string,
  usage: DecisionsUsage,
): Promise<void> {
  const tokens = usage?.total_tokens;
  const hasUsage = typeof tokens === "number" && Number.isInteger(tokens) && tokens >= 0 && tokens <= MAX_POSTGRES_INTEGER;
  try {
    const { data, error } = await client.rpc("settle_decisions_budget", {
      p_reservation_id: reservationId,
      ...(hasUsage ? { p_consumed_tokens: tokens } : {}),
    }).abortSignal(AbortSignal.timeout(RPC_TIMEOUT_MS));
    if (!error && typeof data === "boolean") return;
  } catch {
    // A transport failure also leaves the reservation charged in the ledger.
  }
  console.warn("Impossible de solder une réservation Decisions.");
}

/** Use the authenticated server context after authorizing the scoped resource. */
export async function reserveDurableDecisionsCall(
  member: Pick<AuthenticatedTenantContext, "tenantId" | "userId">,
  scopeId: string,
  estimate: number,
  limits: BudgetLimits,
): Promise<DurableDecisionsCall> {
  try {
    const client = createServiceRoleClient();
    const { data, error } = await client.rpc("reserve_decisions_budget", {
      p_tenant_id: member.tenantId,
      p_user_id: member.userId,
      p_usage_key: limits.usageKey,
      p_scope_id: scopeId,
      p_reserved_tokens: estimate,
      p_scope_limit: limits.scopeLimit,
      p_member_limit: limits.memberLimit,
    }).abortSignal(AbortSignal.timeout(RPC_TIMEOUT_MS));
    if (error) return UNAVAILABLE;

    const parsed = reservationSchema.safeParse(data);
    if (!parsed.success) return UNAVAILABLE;
    const reservation = parsed.data;

    if (reservation.status === "scope_limit") {
      return { refused: limits.scopeLimitReason ?? "Le plafond de jetons pour cette opération est atteint." };
    }
    if (reservation.status === "member_limit") {
      return { refused: "Votre plafond estimatif de suggestions dans cette entreprise est atteint." };
    }

    let settlement: Promise<void> | undefined;
    return {
      finish(usage) {
        settlement ??= settleReservation(client, reservation.reservation_id, usage);
        return settlement;
      },
    };
  } catch {
    return UNAVAILABLE;
  }
}
