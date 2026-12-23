import { after } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  badRequest,
  conflict,
  internalError,
  notFound,
  ok,
  toErrorResponse,
} from "@/lib/http/api-response";
import {
  generateEstimatePdfNow,
  getEstimatePdfStatus,
  markEstimatePdfFailed,
  markEstimatePdfProcessing,
} from "@/lib/estimates/pdf-generator";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import {
  ESTIMATE_DRAFT_LOCK_SESSION_HEADER,
  normalizeEstimateDraftLockSessionId,
} from "@/lib/estimates/lock-session";
import { estimatePdfLayoutSchema } from "@/lib/estimates/schemas";
import { uuidRouteParam } from "@/lib/http/request";

export const runtime = "nodejs";

const requestBodySchema = z.object({
  layout: estimatePdfLayoutSchema.optional(),
});

type JsonErrorPayload = {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

async function parseRequestBody(request: Request) {
  const rawBody = await request.text();
  if (!rawBody.trim()) return {};
  try {
    return requestBodySchema.parse(JSON.parse(rawBody)) as {
      layout?: EstimatePdfLayoutOptions;
    };
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw badRequest("Le corps JSON est invalide.");
    }
    throw error;
  }
}

function parseForceQuery(request: Request) {
  const rawValue = new URL(request.url).searchParams.get("force");
  if (!rawValue) return false;

  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }

  return false;
}

function parseFormatQuery(request: Request) {
  const rawValue = new URL(request.url).searchParams.get("format");
  if (!rawValue) return null;

  const normalized = rawValue.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function toSafeErrorMessage(error: unknown) {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message.length > 0) return message;
  }

  return "Une erreur est survenue pendant la generation du PDF.";
}

function jsonError(input: {
  status: 404 | 500;
  code: "PDF_NOT_READY" | "PDF_GENERATION_FAILED";
  message: string;
  details?: unknown;
}) {
  const payload: JsonErrorPayload = {
    ok: false,
    error: {
      code: input.code,
      message: input.message,
      details: input.details,
    },
  };

  return NextResponse.json(payload, {
    status: input.status,
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const force = parseForceQuery(request);
    const body = await parseRequestBody(request);

    const currentStatus = await getEstimatePdfStatus(versionId);

    if (!force) {
      if (currentStatus.status === "ready") {
        return ok(currentStatus);
      }

      if (currentStatus.status === "processing") {
        return NextResponse.json(
          {
            ok: true,
            data: currentStatus,
          },
          { status: 202 }
        );
      }
    }

    const publicationClaim = await markEstimatePdfProcessing(
      versionId,
      normalizeEstimateDraftLockSessionId(request.headers.get(ESTIMATE_DRAFT_LOCK_SESSION_HEADER)),
    );

    after(async () => {
      try {
        await generateEstimatePdfNow(versionId, {
          force,
          triggeredBy: "manual",
          layout: body.layout,
          publicationClaim,
        });
      } catch (error) {
        try {
          await markEstimatePdfFailed(
            versionId,
            toSafeErrorMessage(error),
            publicationClaim,
          );
        } catch {
          // Best effort update: avoid failing the response lifecycle.
        }
      }
    });

    return NextResponse.json(
      {
        ok: true,
        data: {
          status: "processing",
        },
      },
      { status: 202 }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const format = parseFormatQuery(request);
    const status = await getEstimatePdfStatus(versionId);

    if (format === "json") {
      if (status.status === "ready") {
        return ok(status);
      }

      if (status.status === "processing") {
        return NextResponse.json(
          {
            ok: true,
            data: status,
          },
          { status: 202 }
        );
      }

      if (status.status === "failed") {
        return jsonError({
          status: 500,
          code: "PDF_GENERATION_FAILED",
          message:
            status.last_error ?? "La génération du PDF a échoué pour cette version.",
          details: status,
        });
      }

      return jsonError({
        status: 404,
        code: "PDF_NOT_READY",
        message: "Aucun PDF généré pour cette version.",
        details: status,
      });
    }

    if (status.status === "ready") {
      return NextResponse.redirect(status.download_url, { status: 307 });
    }

    if (status.status === "failed") {
      throw internalError(
        status.last_error ?? "La génération du PDF a échoué pour cette version.",
        status,
        "PDF_GENERATION_FAILED"
      );
    }

    if (status.status === "processing") {
      throw conflict("Generation PDF en cours.", status, "PDF_NOT_READY");
    }

    throw notFound("Aucun PDF généré pour cette version.", status, "PDF_NOT_READY");
  } catch (error) {
    return toErrorResponse(error);
  }
}
