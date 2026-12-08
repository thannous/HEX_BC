import { uiString } from "@/components/i18n/ui-copy";
import { translateTakeoffReason } from "@/lib/takeoff/launch-reason-copy";

export type TakeoffActionFailure = {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  reloadSettings?: true;
};

export type SafeTakeoffActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: TakeoffActionFailure };

export class TakeoffActionError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly reloadSettings: boolean;

  constructor(failure: TakeoffActionFailure) {
    super(failure.message);
    this.name = "TakeoffActionError";
    this.status = failure.status;
    this.code = failure.code;
    this.retryable = failure.retryable;
    this.reloadSettings = failure.reloadSettings === true;
  }
}

/**
 * Throw locally after transport, so production Server Actions preserve safe text. A takeoff reason the server wrote in
 * French (launch-reason-copy.ts) is said in the member's language; any other text as written.
 */
export function unwrapTakeoffActionResult<T>(result: SafeTakeoffActionResult<T>): T {
  if (!result.ok) throw new TakeoffActionError({ ...result.error, message: translateTakeoffReason(result.error.message, uiString) });
  return result.data;
}
