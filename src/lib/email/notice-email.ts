import { emailAppOrigin } from "@/lib/email/app-origin";
import { readOutgoingEmailRouting } from "@/lib/email/outgoing-routing";

/** The e-mails given up in one run, counted by delivery code: a code alone, never an address or an identifier. */
export type EmailsGivenUp = Record<string, number>;

/**
 * What one run of a notice's drain answers to the recovery sweep. What an e-mail lost is only known by the run that
 * settles it: a later one no longer sees it, so nothing here may be dropped on the way to the sweep's check
 * (scripts/check-durable-recovery.mjs).
 */
export type NoticeEmailDrain = {
  claimed: number;
  /** The queue could not be read or written: what was counted before that still stands. */
  failed: boolean;
  /** The deployment cannot write an e-mail while something waits for one, even when no attempt was due in this run. */
  configurationMissing: boolean;
  /** Every end that is not a delivery, an unknown outcome included. */
  givenUp: EmailsGivenUp;
};

export const emptyNoticeEmailDrain = (): NoticeEmailDrain =>
  ({ claimed: 0, failed: false, configurationMissing: false, givenUp: {} });

export function countGivenUp(givenUp: EmailsGivenUp, code: string | null | undefined) {
  const key = code || "CODE_NOT_RECORDED";
  givenUp[key] = (givenUp[key] ?? 0) + 1;
}

/** What a deployment must hold to write a notice: sender, provider key, application origin and routing. Throws without one. */
export function readNoticeEmailConfiguration(env: Readonly<Record<string, string | undefined>>) {
  const from = env.EMAIL_FROM?.trim();
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!from || !apiKey) throw new Error("Missing Resend configuration.");
  // One application, one origin: every notice links to the same.
  return { from, apiKey, origin: emailAppOrigin(env.MERGEONE_TAKEOFF_EMAIL_ORIGIN), routing: readOutgoingEmailRouting(env) };
}

export function isNoticeEmailConfigured(env: Readonly<Record<string, string | undefined>>): boolean {
  try {
    readNoticeEmailConfiguration(env);
    return true;
  } catch {
    return false;
  }
}
