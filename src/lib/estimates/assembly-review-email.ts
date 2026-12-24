import "server-only";

import { Resend, type CreateEmailOptions, type ErrorResponse } from "resend";

import {
  areNoticeEmailsEnabled, countGivenUp, emptyNoticeEmailDrain, isNoticeEmailConfigured, NOTICE_STALE_AFTER_MS,
  readNoticeEmailConfiguration, type NoticeEmailDrain,
} from "@/lib/email/notice-email";
import { isOneMailbox, routeOutgoingEmail } from "@/lib/email/outgoing-routing";
import { ASSEMBLIES_AWAITING_REVIEW_HREF, assemblyReviewWords } from "@/lib/estimates/assembly-review";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";

/** One queued e-mail, as `claim_assembly_review_email` hands it over. */
export type AssemblyReviewEmailClaim =
  Database["public"]["Functions"]["claim_assembly_review_email"]["Returns"][number];

type Settlement =
  | { state: "sent"; providerId: string }
  | { state: "failed"; code: string }
  | { state: "pending"; code: string; retryAt: string };

type DeliveryIO = {
  settle: (result: Settlement) => Promise<void>;
  send: (message: CreateEmailOptions, key: string) => Promise<{
    data: { id: string } | null;
    error: Pick<ErrorResponse, "name" | "statusCode"> | null;
  }>;
};

export type AssemblyReviewEmailDrain = NoticeEmailDrain & { queued: number };

const RETRY_DELAYS_SECONDS = [60, 300, 900, 3_600, 14_400] as const;
const MAX_ATTEMPTS = 6;
// Resend retains the key for 24 hours: a later attempt could send the message twice.
const IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1_000;
// Queued before the notices were turned off: closed without a send when they are on again, and nothing to alert about.
const STALE_CODE = "NOTICE_STALE";
const SEND_TIMEOUT_MS = 15_000;
// The sweep that sends these e-mails recovers other work after them: the rest of the queue waits for the next one.
const DRAIN_BUDGET_MS = 30_000;

/** What the e-mail says: how many ouvrages wait, why it matters, and where to validate them. */
export function assemblyReviewEmailWording(count: number, link: string) {
  const { waiting, consequence, open } = assemblyReviewWords(count);
  return {
    subject: waiting,
    text: [
      `${waiting} dans la bibliothèque de votre entreprise.`,
      consequence,
      "",
      open,
      link,
      "",
      "Vous recevez ce message parce que vous pouvez valider les ouvrages de votre entreprise. "
        + "Il est envoyé au plus une fois par jour.",
    ].join("\n"),
  };
}

function retryOrStop(claim: AssemblyReviewEmailClaim, now: Date, code: string): Settlement {
  if (claim.attempt_count >= MAX_ATTEMPTS) return { state: "failed", code };
  const delay = RETRY_DELAYS_SECONDS[Math.min(Math.max(claim.attempt_count, 1) - 1, RETRY_DELAYS_SECONDS.length - 1)];
  return { state: "pending", code, retryAt: new Date(now.getTime() + delay * 1_000).toISOString() };
}

/** Sends one claimed e-mail, records its outcome and returns it. */
export async function deliverAssemblyReviewEmail(
  claim: AssemblyReviewEmailClaim,
  io: DeliveryIO,
  env: Readonly<Record<string, string | undefined>>,
  now: Date,
): Promise<Settlement> {
  const settle = async (result: Settlement) => {
    await io.settle(result);
    return result;
  };
  const age = now.getTime() - Date.parse(claim.created_at);
  if (age >= NOTICE_STALE_AFTER_MS) return settle({ state: "failed", code: STALE_CODE });
  if (age >= IDEMPOTENCY_WINDOW_MS) {
    return settle({ state: "failed", code: "IDEMPOTENCY_WINDOW_EXPIRED" });
  }
  if (!isOneMailbox(claim.recipient_email)) {
    return settle({ state: "failed", code: "RECIPIENT_UNAVAILABLE" });
  }

  let request: CreateEmailOptions;
  try {
    const { from, origin, routing } = readNoticeEmailConfiguration(env);
    const link = new URL(ASSEMBLIES_AWAITING_REVIEW_HREF, origin).href;
    const { subject, text } = assemblyReviewEmailWording(claim.pending_count, link);
    const routed = routeOutgoingEmail(routing, { to: claim.recipient_email, subject });
    request = { from, to: routed.to, subject: routed.subject, text };
  } catch {
    return settle(retryOrStop(claim, now, "DELIVERY_CONFIGURATION_UNAVAILABLE"));
  }

  let response: Awaited<ReturnType<DeliveryIO["send"]>>;
  try {
    response = await io.send(request, `assembly-review/${claim.id}`);
  } catch {
    return settle(retryOrStop(claim, now, "PROVIDER_OUTCOME_UNKNOWN"));
  }
  if (response.data?.id) return settle({ state: "sent", providerId: response.data.id });
  // The key was used with another message (the configuration changed between two attempts): never a second send.
  if (response.error?.name === "invalid_idempotent_request") {
    return settle({ state: "failed", code: "PROVIDER_IDEMPOTENCY_CONFLICT" });
  }
  if (response.error?.name === "rate_limit_exceeded") return settle(retryOrStop(claim, now, "PROVIDER_RATE_LIMITED"));
  if (response.error?.statusCode && [400, 401, 403, 404, 422].includes(response.error.statusCode)) {
    return settle({ state: "failed", code: "PROVIDER_REJECTED" });
  }
  return settle(retryOrStop(claim, now, "PROVIDER_OUTCOME_UNKNOWN"));
}

/**
 * One turn of the recovery sweep: queue the e-mails of the companies whose ouvrages wait for a validation, then send
 * what is due. A database that has not received the migration yet has nothing to send: that is not a failure.
 * These e-mails are kept out of the application's reach, so what stops one is said here: it answers with what it gave
 * up and whether the deployment can write an e-mail (NoticeEmailDrain). A database error ends the turn, not the
 * account of it. With the notices off (areNoticeEmailsEnabled) it does nothing and has nothing to report.
 */
export async function drainAssemblyReviewEmails(
  options: { limit?: number; clock?: () => number } = {},
): Promise<AssemblyReviewEmailDrain> {
  const report: AssemblyReviewEmailDrain = { queued: 0, ...emptyNoticeEmailDrain() };
  if (!areNoticeEmailsEnabled(process.env)) return report;
  try {
    await sendDueReviewEmails(options, report);
  } catch {
    report.failed = true;
    console.error("assembly_review.email.drain_failed");
  }
  return report;
}

async function sendDueReviewEmails(options: { limit?: number; clock?: () => number }, report: AssemblyReviewEmailDrain) {
  const client = createServiceRoleClient();
  const clock = options.clock ?? Date.now;
  const { data: queued, error: queueError } = await client.rpc("queue_assembly_review_emails");
  if (queueError?.code === "PGRST202") {
    console.warn("assembly_review.email.migration_missing");
    return;
  }
  if (queueError) throw new Error("Impossible de préparer les courriels des ouvrages à valider.");
  report.queued = queued ?? 0;

  const limit = Math.max(1, Math.min(options.limit ?? 10, 50));
  const deadline = clock() + DRAIN_BUDGET_MS;
  for (let index = 0; index < limit && clock() < deadline; index += 1) {
    const { data, error } = await client.rpc("claim_assembly_review_email");
    if (error) throw new Error("Impossible de réserver le courriel des ouvrages à valider.");
    const row = data?.[0];
    if (!row?.lease_token) break;
    report.claimed += 1;

    const outcome = await deliverAssemblyReviewEmail(row, {
      async settle(result) {
        const { error } = await client.rpc("settle_assembly_review_email", {
          p_id: row.id,
          p_lease_token: row.lease_token,
          p_state: result.state,
          p_code: result.state === "sent" ? undefined : result.code,
          p_provider_id: result.state === "sent" ? result.providerId : undefined,
          p_retry_at: result.state === "pending" ? result.retryAt : undefined,
        });
        if (error) throw new Error("Impossible d’enregistrer la livraison du courriel des ouvrages à valider.");
      },
      send: (message, key) => new Resend(process.env.RESEND_API_KEY?.trim()).emails.send(message, {
        idempotencyKey: key,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      }),
    }, process.env, new Date(clock()));
    if (outcome.state === "failed" && outcome.code !== STALE_CODE) {
      countGivenUp(report.givenUp, outcome.code);
      console.error("assembly_review.email.given_up", { code: outcome.code });
    }
  }

  // The queue is out of reach here, and an e-mail between two attempts is not claimed. The ouvrages themselves say
  // whether anything waits: no e-mail stays queued without one (queue_assembly_review_emails withdraws it), and one
  // whose e-mail was given up still waits for a validation nobody was told about.
  if (!isNoticeEmailConfigured(process.env)) {
    const { data, error } = await client.from("estimate_assemblies").select("id").in("review_state", ["draft", "review"]).limit(1);
    if (error) throw new Error("Impossible de lire les ouvrages à valider.");
    report.configurationMissing = data.length > 0;
  }
}
