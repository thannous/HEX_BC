import { z } from "zod";

import { AFFAIRE_HUB_PANELS, type AffaireHubPanel } from "@/lib/affaires/hub-panels";
import { parseAffaireHubPanelQuery, readAffaireHubPanel } from "@/lib/affaires/hub-panels-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { withPrivateNoStore } from "@/lib/http/response";

const paramsSchema = z.object({
  projectId: z.string().uuid("projectId invalide."),
  panel: z.enum(AFFAIRE_HUB_PANELS as [AffaireHubPanel, ...AffaireHubPanel[]]),
});
const versionIdSchema = z.string().uuid("versionId invalide.").nullable();

// A panel of the affaire page that its first response left out, read when the member opens its section. The query is
// the page's own address (register and journal filters, timeline page) plus the current version the page shows.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string; panel: string }> }
) {
  try {
    const { projectId, panel } = paramsSchema.parse(await params);
    const searchParams = new URL(request.url).searchParams;
    const versionId = versionIdSchema.parse(searchParams.get("versionId"));
    const data = await readAffaireHubPanel(projectId, panel, {
      versionId,
      query: parseAffaireHubPanelQuery(Object.fromEntries(searchParams)),
    });
    return withPrivateNoStore(ok(data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
