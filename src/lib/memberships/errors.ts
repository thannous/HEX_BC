import type { PostgrestError } from "@supabase/supabase-js";
import { ZodError } from "zod";

import { apiErrorFactories, type ApiErrorFactoryInit } from "@/lib/http/api-error";
import {
  mapPostgrestError,
  toErrorResponse as toSharedErrorResponse,
} from "@/lib/http/errors";

export { ok } from "@/lib/http/api-response";

export class MembershipsApiError extends Error {
  readonly status: ApiErrorFactoryInit["status"];
  readonly code: string;
  readonly details?: unknown;

  constructor({ status, code, message, details }: ApiErrorFactoryInit) {
    super(message);
    this.name = "MembershipsApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const { badRequest, unauthorized, forbidden, notFound, conflict, internalError } =
  apiErrorFactories((init) => new MembershipsApiError(init));

export function mapSupabaseError(
  error: PostgrestError,
  fallbackMessage: string
): MembershipsApiError {
  return mapPostgrestError(error, fallbackMessage, {
    forbidden,
    notFound,
    conflict,
    badRequest,
  });
}

function fromZodError(error: ZodError): MembershipsApiError {
  return new MembershipsApiError({
    status: 400,
    code: "VALIDATION_ERROR",
    message: "Payload invalide.",
    details: {
      issues: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
        code: issue.code,
      })),
    },
  });
}

export function toErrorResponse(error: unknown) {
  return toSharedErrorResponse(error, {
    isApiError: (value): value is MembershipsApiError =>
      value instanceof MembershipsApiError,
    mapZodError: fromZodError,
    createInternalError: () => internalError(),
    unexpectedLogMessage: "Unexpected memberships API error",
  });
}
