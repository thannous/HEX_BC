import { z } from "zod";

import { AFFAIRE_HUB_PANELS, type AffaireHubPanel } from "@/lib/affaires/hub-panels";
import { parseAffaireHubPanelQuery, readAffaireHubPanel } from "@/lib/affaires/hub-panels-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { withPrivateNoStore } from "@/lib/http/response";

const paramsSchema = z.object({
  projectId: z.string().uuid("projectId invalide."),
  panel: z.enum(AFFAIRE_HUB_PANELS as [AffaireHubPanel, ...AffaireHubPanel[]]),
});

// A panel of the affaire page that its first response left out, read when the member opens its section. The query is
// the page's own address (the timeline's page). One call is one request scope: the member, the affaire's check and the
// reads its loader shares are read once (React `cache` does not memoize in a Route Handler).
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string; panel: string }> }
) {
  try {
    const { projectId, panel } = paramsSchema.parse(await params);
    const query = parseAffaireHubPanelQuery(Object.fromEntries(new URL(request.url).searchParams));
    const data = await runInRouteRequestScope(() => readAffaireHubPanel(projectId, panel, query));
    return withPrivateNoStore(ok(data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
