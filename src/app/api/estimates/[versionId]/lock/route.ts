import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import {
  ESTIMATE_DRAFT_LOCK_SESSION_HEADER,
  RETIRE_DRAFT_LOCK_SESSION_HEADER,
  normalizeEstimateDraftLockSessionId,
} from "@/lib/estimates/lock-session";
import { acquireLock, releaseLock, renewLock } from "@/lib/estimates/locks";
import { uuidRouteParam } from "@/lib/http/request";

function getSessionId(request: Request) {
  const sessionId = normalizeEstimateDraftLockSessionId(
    request.headers.get(ESTIMATE_DRAFT_LOCK_SESSION_HEADER)
  );

  if (!sessionId) {
    throw badRequest("Identifiant de page d'édition invalide.");
  }

  return sessionId;
}

function parseForceQuery(request: Request) {
  const rawValue = new URL(request.url).searchParams.get("force");
  if (!rawValue) {
    return false;
  }

  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") {
    return true;
  }

  if (normalized === "0" || normalized === "false") {
    return false;
  }

  throw badRequest("Paramètre force invalide.");
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const sessionId = getSessionId(request);
    const data = await acquireLock(versionId, sessionId);
    return ok(data, 201);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const sessionId = getSessionId(request);
    const force = parseForceQuery(request);
    const data = await renewLock(versionId, sessionId, {
      force,
    });
    return ok(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const sessionId = getSessionId(request);
    const force = parseForceQuery(request);
    const data = await releaseLock(versionId, sessionId, {
      force,
      retire: !force && request.headers.get(RETIRE_DRAFT_LOCK_SESSION_HEADER) === "1",
    });
    return ok(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}
