import { NextResponse } from "next/server";

import { ok } from "@/lib/http/api-response";
import { withPrivateNoStore } from "@/lib/http/response";
import { readTakeoffActivityMarkerForMember } from "@/lib/takeoff/activity-marker-server";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { toRequestActivityReadError, toSessionReadError } from "@/lib/takeoff/request-activity-server";
import { UUID_PATTERN as UUID } from "@/lib/value-guards";

/**
 * Whether the affaire's takeoff moved since a screen last read it, at the cost of the member's tenant and one read:
 * the screens poll this while something runs and read their own answers again only when the marker moved.
 */
export async function GET(request: Request) {
  const projectId = new URL(request.url).searchParams.get("project_id");
  if (!projectId || !UUID.test(projectId)) {
    return NextResponse.json({ ok: false, error: { code: "BAD_REQUEST", message: "project_id requis.", retryable: false } },
      { status: 400 });
  }
  try {
    return withPrivateNoStore(ok(await readTakeoffActivityMarkerForMember(projectId.toLowerCase())));
  } catch (error) {
    // A timeout, a lost connection or an Auth service that did not answer is a check to try again; only a refusal stops
    // the screens' reads.
    return toTakeoffRouteErrorResponse(toRequestActivityReadError(await toSessionReadError(error)));
  }
}
