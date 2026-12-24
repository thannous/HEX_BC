import "server-only";

import { randomUUID } from "node:crypto";

import type { EstimateEmailDispatch } from "@/lib/email/estimate-email-dispatch-contracts";
import {
  claimEstimateEmailDispatch,
  failEstimateEmailDispatch,
  listDueEstimateEmailDispatches,
} from "@/lib/email/estimate-email-dispatch-repository";
import {
  deliverEstimateEmailDispatch,
  downloadFrozenEstimatePdf,
} from "@/lib/email/estimate-email-delivery";
import { countGivenUp, type EmailsGivenUp } from "@/lib/email/notice-email";

export const MAX_ESTIMATE_EMAIL_OUTBOX_ATTEMPTS = 5;

export type EmailOutboxDrainResult = {
  claimed: number;
  sent: number;
  failed: number;
  dead: number;
  blocked: number;
  skipped: boolean;
  /** The deployment has no provider key or no readable routing, and an e-mail is due: none was attempted. */
  configurationMissing: boolean;
  /** Every end that is not a delivery reached in this run, by code; `dead` counts the exhausted attempts among them. */
  givenUp: EmailsGivenUp;
  errors: string[];
};

const DELIVERY_UNKNOWN = "ESTIMATE_EMAIL_DELIVERY_UNKNOWN";
/** The refusals of deliverEstimateEmailDispatch that leave the dispatch in a state no sweep takes up again. */
const GIVEN_UP_CODES = new Set([
  DELIVERY_UNKNOWN,
  "ESTIMATE_EMAIL_PROVIDER_REJECTED",
  "ESTIMATE_EMAIL_PDF_UNAVAILABLE",
  "ESTIMATE_EMAIL_ROUTING_NOT_RECORDED",
]);
/** Its refusals before the dispatch is claimed, when the routing cannot be read. */
const CONFIGURATION_CODES = new Set(["EMAIL_REDIRECT_NOT_CONFIGURED", "EMAIL_DELIVERY_MODE_INVALID"]);

const TERMINAL_ESTIMATE_EMAIL_STATUSES = new Set([
  "sent",
  "delivered",
  "bounced",
  "unknown",
  "failed",
]);

/** Logged at once, as the two notice drains do: the sweep that settles it is the only one that knows. */
function giveUp(result: EmailOutboxDrainResult, code: string) {
  countGivenUp(result.givenUp, code);
  console.error("estimate.email.given_up", { code });
}

/**
 * Replays due dispatches. The DB contract (`assert_estimate_email_dispatch_actor`)
 * requires a real admin/engineer actor of the tenant, so each row is replayed
 * under its own `created_by` unless an explicit actor is provided. A system
 * actor is not accepted by the RPCs; rows without a creator are reported, not
 * retried silently.
 */
export async function drainEstimateEmailOutbox(
  dependencies: {
    listDue?: () => Promise<EstimateEmailDispatch[]>;
    deliver?: typeof deliverEstimateEmailDispatch;
    claim?: typeof claimEstimateEmailDispatch;
    fail?: typeof failEstimateEmailDispatch;
    loadPdfBuffer?: (dispatch: EstimateEmailDispatch) => Promise<Buffer>;
    apiKey?: string | null;
    maxAttempts?: number;
    actorUserId?: string;
    now?: Date;
  } = {}
): Promise<EmailOutboxDrainResult> {
  const maxAttempts = Math.max(
    1,
    dependencies.maxAttempts ?? MAX_ESTIMATE_EMAIL_OUTBOX_ATTEMPTS
  );
  const deliver = dependencies.deliver ?? deliverEstimateEmailDispatch;
  const claim = dependencies.claim ?? claimEstimateEmailDispatch;
  const fail = dependencies.fail ?? failEstimateEmailDispatch;
  const apiKey = dependencies.apiKey ?? process.env.RESEND_API_KEY ?? "";

  const due = dependencies.listDue
    ? await dependencies.listDue()
    : await listDueEstimateEmailDispatches(dependencies.now ?? new Date());
  const dispatches = Array.isArray(due) ? due : due.dispatches;

  const result: EmailOutboxDrainResult = {
    claimed: 0,
    sent: 0,
    failed: 0,
    dead: 0,
    blocked: Array.isArray(due) ? 0 : due.blocked,
    skipped: dispatches.length === 0,
    configurationMissing: false,
    givenUp: {},
    errors: [],
  };

  for (const dispatch of dispatches) {
    const actorUserId = dependencies.actorUserId ?? dispatch.created_by;
    if (!actorUserId) {
      result.failed += 1;
      result.errors.push(
        `Dispatch ${dispatch.id}: aucun acteur (created_by) pour rejouer l'envoi.`
      );
      continue;
    }

    result.claimed += 1;
    if (dispatch.attempt_count >= maxAttempts) {
      // `fail_estimate_email_dispatch` only accepts a lease-less failure for
      // `preparing`; a queued/processing row must be closed under a lease we hold.
      try {
        const leaseToken = randomUUID();
        const claimed = await claim({
          dispatchId: dispatch.id,
          tenantId: dispatch.tenant_id,
          actorUserId,
          leaseToken,
        });
        if (TERMINAL_ESTIMATE_EMAIL_STATUSES.has(claimed.status)) {
          // The claim itself ends a dispatch whose idempotency window has passed.
          if (claimed.status === "unknown") {
            result.failed += 1;
            giveUp(result, DELIVERY_UNKNOWN);
          }
          continue;
        }
        await fail({
          dispatchId: dispatch.id,
          tenantId: dispatch.tenant_id,
          actorUserId,
          leaseToken,
          errorCode: "ESTIMATE_EMAIL_RETRY_CAP",
          errorMessage: `Plafond de ${maxAttempts} tentatives atteint.`,
        });
        result.dead += 1;
        giveUp(result, "ESTIMATE_EMAIL_RETRY_CAP");
        result.failed += 1;
      } catch (error) {
        result.errors.push(
          error instanceof Error ? error.message : "Échec de cloture outbox."
        );
      }
      continue;
    }

    if (!apiKey && !dependencies.deliver) {
      result.configurationMissing = true;
      result.errors.push("RESEND_API_KEY manquant pour drainer l'outbox.");
      result.failed += 1;
      continue;
    }

    try {
      await deliver({
        dispatch,
        actorUserId,
        apiKey,
        loadPdfBuffer: async () => {
          if (dependencies.loadPdfBuffer) {
            return dependencies.loadPdfBuffer(dispatch);
          }
          return downloadFrozenEstimatePdf(dispatch);
        },
        retryDelaysMs: [],
      });
      result.sent += 1;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code ?? "";
      if (GIVEN_UP_CODES.has(code)) giveUp(result, code);
      if (CONFIGURATION_CODES.has(code)) result.configurationMissing = true;
      result.failed += 1;
      result.errors.push(
        error instanceof Error ? error.message : "Échec de replay outbox."
      );
    }
  }

  return result;
}
