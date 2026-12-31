import "server-only";

import { Resend, type CreateEmailOptions, type ErrorResponse } from "resend";

/** What the two notice e-mails (notice-email.ts, which pages also read) must agree on about the provider. */

// Resend retains the key for 24 hours, and a later attempt could send the message twice. Leave time for clock skew
// and transport.
export const NOTICE_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1_000;
export const NOTICE_SEND_TIMEOUT_MS = 15_000;

type ProviderError = Pick<ErrorResponse, "name" | "statusCode">;

export type SendNoticeEmail = (message: CreateEmailOptions, key: string) => Promise<{
  data: { id: string } | null;
  error: ProviderError | null;
}>;

export const sendNoticeEmail: SendNoticeEmail = (message, key) =>
  new Resend(process.env.RESEND_API_KEY?.trim()).emails.send(message, {
    idempotencyKey: key,
    signal: AbortSignal.timeout(NOTICE_SEND_TIMEOUT_MS),
  });

/** The provider refused the message itself: another attempt would get the same answer. */
export const isRefusedByProvider = (error: ProviderError | null) =>
  error?.statusCode != null && [400, 401, 403, 404, 422].includes(error.statusCode);
