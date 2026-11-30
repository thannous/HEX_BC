import { badRequest, ok } from "@/lib/http/api-response";
import { readTakeoffAnalysisSettings } from "@/lib/takeoff/analysis-settings-server";
import { toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { UUID_PATTERN } from "@/lib/value-guards";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const projectId = params.get("project_id");
    const id = params.get("id");
    const kind = params.get("kind");
    if (!projectId || !UUID_PATTERN.test(projectId) || !id || !UUID_PATTERN.test(id) || (kind !== "request" && kind !== "job")) {
      throw badRequest("Identifiants d’affaire et d’analyse requis.");
    }
    const response = ok(await readTakeoffAnalysisSettings(projectId.toLowerCase(), { kind, id: id.toLowerCase() }));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
