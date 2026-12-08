import { z } from "zod";

import { fetchAffaireHubPlansSummary, fetchAffaireHubPlansSummaryWithItemDecisions } from "@/lib/affaires/server";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { fetchAffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { withPrivateNoStore } from "@/lib/http/response";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

// The affaire page reads its dossier here while documents are added or analysed, instead of
// refreshing the router: a refresh holds back what the person's saves bring to the screen (TI-722).
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> }
) {
  try {
    const { projectId } = z.object({ projectId: z.string().uuid("projectId invalide.") }).parse(await params);
    const search = new URL(request.url).searchParams;
    const withPlans = search.get("plans") === "1";
    // The list's decisions only for the overview's own reload (`items=1`), never for the dossier's poll.
    const readPlans = withPlans && search.get("items") === "1" ? fetchAffaireHubPlansSummaryWithItemDecisions : fetchAffaireHubPlansSummary;
    const [workspace, plansSummary] = await Promise.all([
      fetchAffaireIntakeWorkspace(projectId),
      withPlans
        ? requireAffaireAccess(projectId, "read")
          .then(({ context }) => isTakeoffEnabled(context.tenantId))
          // The plans complete the read: when they cannot be read, the page keeps those it shows.
          .then((enabled) => enabled ? readPlans(projectId) : null)
          .catch(() => undefined)
        : undefined,
    ]);
    const response = ok(plansSummary === undefined ? { workspace } : { workspace, plansSummary });
    return withPrivateNoStore(response);
  } catch (error) {
    return toErrorResponse(error);
  }
}
